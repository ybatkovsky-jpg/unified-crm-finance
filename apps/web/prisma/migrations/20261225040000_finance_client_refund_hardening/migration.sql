-- FIN-C.5.5.3 remediation R01..R04: dedicated client-refund category, deleted recipient check,
-- DB description/category/result-id binding checks. Additive on top of migration112 (not rewritten).

-- R03: explicit dedicated expense category for client refunds (never fall back to any other expense category).
INSERT INTO "Category" (id, name, type, "order", "isActive", "updatedAt")
SELECT 'fin-client-refund-category', 'Возврат клиенту', 'expense', 98, true, now()
WHERE NOT EXISTS (SELECT 1 FROM "Category" WHERE name = 'Возврат клиенту' AND type = 'expense');

-- R01: a soft-deleted recipient can no longer match the approved recipient snapshot.
CREATE OR REPLACE FUNCTION finance_client_refund_recipient_valid(p_project TEXT, r JSONB) RETURNS BOOLEAN LANGUAGE plpgsql STABLE AS $$
DECLARE c "Contact"%ROWTYPE; pc TEXT;
BEGIN
  IF r IS NULL OR jsonb_typeof(r) <> 'object' THEN RETURN FALSE; END IF;
  IF NOT (r ? 'contactId') OR jsonb_typeof(r->'contactId') <> 'string' THEN RETURN FALSE; END IF;
  IF NOT (r ? 'companyName') OR jsonb_typeof(r->'companyName') NOT IN ('string','null') THEN RETURN FALSE; END IF;
  IF NOT (r ? 'firstName') OR jsonb_typeof(r->'firstName') NOT IN ('string','null') THEN RETURN FALSE; END IF;
  IF NOT (r ? 'lastName') OR jsonb_typeof(r->'lastName') NOT IN ('string','null') THEN RETURN FALSE; END IF;
  IF NOT (r ? 'middleName') OR jsonb_typeof(r->'middleName') NOT IN ('string','null') THEN RETURN FALSE; END IF;
  IF NOT (r ? 'bankName') OR jsonb_typeof(r->'bankName') NOT IN ('string','null') THEN RETURN FALSE; END IF;
  IF NOT (r ? 'bankAccount') OR jsonb_typeof(r->'bankAccount') NOT IN ('string','null') THEN RETURN FALSE; END IF;
  IF NOT (r ? 'bankBik') OR jsonb_typeof(r->'bankBik') NOT IN ('string','null') THEN RETURN FALSE; END IF;
  IF NOT (r ? 'bankCorrAccount') OR jsonb_typeof(r->'bankCorrAccount') NOT IN ('string','null') THEN RETURN FALSE; END IF;
  SELECT "contactId" INTO pc FROM "Project" WHERE id = p_project;
  IF pc IS NULL OR r->>'contactId' IS DISTINCT FROM pc THEN RETURN FALSE; END IF;
  SELECT * INTO c FROM "Contact" WHERE id = pc;
  IF NOT FOUND OR c."deletedAt" IS NOT NULL THEN RETURN FALSE; END IF;
  IF (r->>'companyName') IS DISTINCT FROM c."companyName"
     OR (r->>'firstName') IS DISTINCT FROM c."firstName"
     OR (r->>'lastName') IS DISTINCT FROM c."lastName"
     OR (r->>'middleName') IS DISTINCT FROM c."middleName"
     OR (r->>'bankName') IS DISTINCT FROM c."bankName"
     OR (r->>'bankAccount') IS DISTINCT FROM c."bankAccount"
     OR (r->>'bankBik') IS DISTINCT FROM c."bankBik"
     OR (r->>'bankCorrAccount') IS DISTINCT FROM c."bankCorrAccount" THEN RETURN FALSE; END IF;
  RETURN TRUE;
END $$;

CREATE OR REPLACE FUNCTION approval_consumption_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cmd "FinancialCommand"%ROWTYPE; tx_row "Transaction"%ROWTYPE; doc "FinanceCashDocument"%ROWTYPE; fc "FinanceCredit"%ROWTYPE;
        mv "FinanceCreditMovement"%ROWTYPE; cp "Counterparty"%ROWTYPE; expected_type TEXT; is_director BOOLEAN;
BEGIN
  IF NEW.type NOT IN ('supplier_advance','client_refund') OR NEW.status <> 'consumed' THEN RETURN NULL; END IF;

  SELECT EXISTS (
    SELECT 1 FROM "User" u JOIN "UserRole" ur ON ur."userId" = u.id JOIN "Role" r ON r.id = ur."roleId"
    WHERE u.id = NEW."decidedBy" AND u."isActive" AND u."deletedAt" IS NULL AND r.code = 'director'
  ) INTO is_director;
  IF NOT is_director THEN RAISE EXCEPTION 'APPROVAL_DECIDER_INVALID'; END IF;

  SELECT * INTO cmd FROM "FinancialCommand" WHERE "idempotencyKey" = NEW."consumedCommandKey";
  expected_type := CASE NEW.type WHEN 'supplier_advance' THEN 'SUPPLIER_ADVANCE' ELSE 'CLIENT_REFUND' END;
  IF NOT FOUND OR cmd.status IS DISTINCT FROM 'POSTED' OR cmd."actorId" IS DISTINCT FROM NEW."consumedBy"
     OR cmd."projectId" IS DISTINCT FROM NEW."projectId" OR cmd."commandType" IS DISTINCT FROM expected_type
     OR cmd."resultJson" IS NULL OR cmd."resultJson"->>'approvalId' IS DISTINCT FROM NEW.id THEN
    RAISE EXCEPTION 'APPROVAL_CONSUMPTION_MISMATCH';
  END IF;

  IF NEW.type = 'supplier_advance' THEN
    IF NEW.binding IS NULL OR NOT finance_supplier_binding_valid(NEW.binding, NEW."projectId", NEW."counterpartyId", NEW.amount) THEN
      RAISE EXCEPTION 'APPROVAL_BINDING_INVALID';
    END IF;
    SELECT * INTO cp FROM "Counterparty" WHERE id = NEW."counterpartyId";
    IF NOT FOUND OR cp."deletedAt" IS NOT NULL THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
    IF (NEW.binding->'supplier'->>'name') IS DISTINCT FROM cp.name
       OR (NEW.binding->'supplier'->>'inn') IS DISTINCT FROM cp.inn
       OR (NEW.binding->'supplier'->>'kpp') IS DISTINCT FROM cp.kpp
       OR (NEW.binding->'supplier'->>'bankName') IS DISTINCT FROM cp."bankName"
       OR (NEW.binding->'supplier'->>'bankAccount') IS DISTINCT FROM cp."bankAccount"
       OR (NEW.binding->'supplier'->>'korAccount') IS DISTINCT FROM cp."korAccount"
       OR (NEW.binding->'supplier'->>'bik') IS DISTINCT FROM cp.bik
       OR (NEW.binding->>'paymentRevision')::int IS DISTINCT FROM cp."paymentRevision" THEN
      RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH';
    END IF;

    SELECT * INTO tx_row FROM "Transaction" WHERE id = cmd."resultId";
    IF NOT FOUND OR tx_row.source IS DISTINCT FROM 'supplier_advance' OR tx_row.type IS DISTINCT FROM 'expense'
       OR tx_row.status IS DISTINCT FROM 'confirmed' OR tx_row."deletedAt" IS NOT NULL
       OR tx_row."projectId" IS DISTINCT FROM NEW."projectId" OR tx_row."counterpartyId" IS DISTINCT FROM NEW."counterpartyId" THEN
      RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH';
    END IF;
    IF NEW.binding->>'projectId' IS DISTINCT FROM NEW."projectId"
       OR NEW.binding->>'counterpartyId' IS DISTINCT FROM NEW."counterpartyId"
       OR round(tx_row.amount * 100)::bigint IS DISTINCT FROM (NEW.binding->>'amountKopecks')::bigint
       OR NEW.amount IS DISTINCT FROM tx_row.amount THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
    SELECT * INTO doc FROM "FinanceCashDocument" WHERE "transactionId" = tx_row.id;
    IF NOT FOUND OR doc.kind IS DISTINCT FROM 'SUPPLIER_ADVANCE' OR doc."amountKopecks" IS DISTINCT FROM round(tx_row.amount * 100)::bigint
       OR doc."commandKey" IS DISTINCT FROM cmd."idempotencyKey" OR doc."projectId" IS DISTINCT FROM NEW."projectId"
       OR doc."counterpartyId" IS DISTINCT FROM NEW."counterpartyId" THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
    SELECT * INTO fc FROM "FinanceCredit" WHERE "sourceCashDocumentId" = doc.id;
    IF NOT FOUND OR fc.kind IS DISTINCT FROM 'SUPPLIER_ADVANCE' OR fc."projectId" IS DISTINCT FROM NEW."projectId"
       OR fc."counterpartyId" IS DISTINCT FROM NEW."counterpartyId" OR fc."originalKopecks" IS DISTINCT FROM doc."amountKopecks" THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
  ELSE
    IF NOT finance_client_refund_binding_valid(NEW.binding, NEW."projectId", NEW.amount)
       OR NOT finance_client_refund_recipient_valid(NEW."projectId", NEW.binding->'recipient') THEN
      RAISE EXCEPTION 'APPROVAL_BINDING_INVALID';
    END IF;
    SELECT * INTO doc FROM "FinanceCashDocument" WHERE "commandKey" = cmd."idempotencyKey" AND kind = 'CLIENT_REFUND';
    IF NOT FOUND OR doc."amountKopecks" IS DISTINCT FROM (NEW.binding->>'amountKopecks')::bigint
       OR doc."projectId" IS DISTINCT FROM NEW."projectId" OR doc."counterpartyId" IS NOT NULL THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
    SELECT * INTO tx_row FROM "Transaction" WHERE id = doc."transactionId";
    IF NOT FOUND OR tx_row.source IS DISTINCT FROM 'client_refund' OR tx_row.type IS DISTINCT FROM 'expense'
       OR tx_row.status IS DISTINCT FROM 'confirmed' OR tx_row."deletedAt" IS NOT NULL
       OR tx_row."projectId" IS DISTINCT FROM NEW."projectId" OR tx_row."counterpartyId" IS NOT NULL
       OR tx_row."amount" IS DISTINCT FROM NEW.amount OR tx_row."externalId" IS DISTINCT FROM cmd."idempotencyKey"
       OR round(tx_row.amount * 100)::bigint IS DISTINCT FROM (NEW.binding->>'amountKopecks')::bigint
       OR tx_row.description IS DISTINCT FROM (NEW.binding->>'description') THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
    IF NOT EXISTS (
      SELECT 1 FROM "Category" c WHERE c.id = tx_row."categoryId" AND c.name = 'Возврат клиенту' AND c.type = 'expense' AND c."isActive"
    ) THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
    SELECT * INTO mv FROM "FinanceCreditMovement" WHERE "cashDocumentId" = doc.id;
    IF NOT FOUND OR mv.kind IS DISTINCT FROM 'REFUND' OR mv."amountKopecks" IS DISTINCT FROM doc."amountKopecks"
       OR mv."commandKey" IS DISTINCT FROM cmd."idempotencyKey" OR mv."creditId" IS DISTINCT FROM (NEW.binding->>'creditId') THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
    SELECT * INTO fc FROM "FinanceCredit" WHERE id = NEW.binding->>'creditId';
    IF NOT FOUND OR fc.kind IS DISTINCT FROM 'CLIENT_OVERPAYMENT' OR fc."projectId" IS DISTINCT FROM NEW."projectId"
       OR fc."counterpartyId" IS NOT NULL OR fc."sourceCashDocumentId" IS DISTINCT FROM (NEW.binding->>'sourceCashDocumentId') THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
    -- R04: POSTED command must point to the real Transaction/document/REFUND movement and committed result values.
    IF cmd."resultKind" IS DISTINCT FROM 'CLIENT_REFUND'
       OR cmd."resultId" IS DISTINCT FROM mv.id
       OR cmd."resultJson"->>'transactionId' IS DISTINCT FROM tx_row.id
       OR cmd."resultJson"->>'cashDocumentId' IS DISTINCT FROM doc.id
       OR cmd."resultJson"->>'movementId' IS DISTINCT FROM mv.id
       OR cmd."resultJson"->>'creditId' IS DISTINCT FROM (NEW.binding->>'creditId')
       OR cmd."resultJson"->>'amountKopecks' IS DISTINCT FROM (NEW.binding->>'amountKopecks')
       OR cmd."resultJson"->>'creditRemainingKopecks' IS DISTINCT FROM fc."remainingKopecks"::text THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
  END IF;
  RETURN NULL;
END $$;
