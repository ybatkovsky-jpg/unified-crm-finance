-- FIN-C.5.5.2: financial approvals on the existing ApprovalRequest, with DB-enforced binding,
-- transition, single-use consumption and two-way FinancialCommand linkage.
ALTER TABLE "ApprovalRequest"
  ADD COLUMN "projectId" TEXT,
  ADD COLUMN "counterpartyId" TEXT,
  ADD COLUMN "binding" JSONB,
  ADD COLUMN "consumedAt" TIMESTAMPTZ(6),
  ADD COLUMN "consumedBy" TEXT,
  ADD COLUMN "consumedCommandKey" TEXT;

ALTER TABLE "ApprovalRequest"
  ADD CONSTRAINT "ApprovalRequest_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "ApprovalRequest_counterpartyId_fkey" FOREIGN KEY ("counterpartyId") REFERENCES "Counterparty"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "ApprovalRequest_consumedBy_fkey" FOREIGN KEY ("consumedBy") REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "ApprovalRequest_consumedCommandKey_fkey" FOREIGN KEY ("consumedCommandKey") REFERENCES "FinancialCommand"("idempotencyKey") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE UNIQUE INDEX "ApprovalRequest_consumedCommandKey_key" ON "ApprovalRequest"("consumedCommandKey");
CREATE INDEX "ApprovalRequest_type_entityId_status_idx" ON "ApprovalRequest"("type","entityId","status");
CREATE INDEX "ApprovalRequest_projectId_status_idx" ON "ApprovalRequest"("projectId","status");

-- Guard: legacy type='payment' rows keep their C5.4 semantics unchanged. New financial approval types
-- get immutable binding fields, strict status transitions, director-only decisions and separation.
CREATE FUNCTION approval_request_financial_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE is_director BOOLEAN;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.type IN ('supplier_advance','client_refund') THEN
      IF NEW.status <> 'pending' THEN RAISE EXCEPTION 'APPROVAL_STATUS_TRANSITION'; END IF;
      IF NEW."projectId" IS NULL OR NEW."entityId" IS DISTINCT FROM NEW."projectId" OR NEW.binding IS NULL
         OR NEW.amount IS NULL OR NEW.amount <= 0 OR NEW."paymentFingerprint" IS NULL
         OR NEW."decidedBy" IS NOT NULL OR NEW."decidedAt" IS NOT NULL
         OR NEW."consumedAt" IS NOT NULL OR NEW."consumedBy" IS NOT NULL OR NEW."consumedCommandKey" IS NOT NULL THEN
        RAISE EXCEPTION 'APPROVAL_BINDING_REQUIRED';
      END IF;
      IF NEW.type = 'supplier_advance' AND NEW."counterpartyId" IS NULL THEN RAISE EXCEPTION 'APPROVAL_BINDING_REQUIRED'; END IF;
      IF NEW.type = 'client_refund' AND NEW."counterpartyId" IS NOT NULL THEN RAISE EXCEPTION 'APPROVAL_BINDING_REQUIRED'; END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.type IN ('supplier_advance','client_refund') THEN RAISE EXCEPTION 'APPROVAL_DELETE_FORBIDDEN'; END IF;
    RETURN OLD;
  END IF;

  -- UPDATE: rows that are legacy on both sides are not governed by these rules.
  IF OLD.type NOT IN ('supplier_advance','client_refund') AND NEW.type NOT IN ('supplier_advance','client_refund') THEN
    RETURN NEW;
  END IF;

  IF NEW.id <> OLD.id OR NEW.type <> OLD.type OR NEW."entityId" IS DISTINCT FROM OLD."entityId"
     OR NEW."projectId" IS DISTINCT FROM OLD."projectId" OR NEW."counterpartyId" IS DISTINCT FROM OLD."counterpartyId"
     OR NEW."requestedBy" <> OLD."requestedBy" OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW."paymentFingerprint" IS DISTINCT FROM OLD."paymentFingerprint" OR NEW.binding IS DISTINCT FROM OLD.binding
     OR NEW."requestedAt" <> OLD."requestedAt" THEN
    RAISE EXCEPTION 'APPROVAL_BINDING_IMMUTABLE';
  END IF;

  IF NEW.status <> OLD.status THEN
    IF NOT ((OLD.status = 'pending' AND NEW.status IN ('approved','rejected','revoked'))
         OR (OLD.status = 'approved' AND NEW.status IN ('consumed','revoked'))) THEN
      RAISE EXCEPTION 'APPROVAL_STATUS_TRANSITION';
    END IF;
  END IF;

  -- The decider identity, once recorded, never changes (also on consumption/revocation).
  IF OLD."decidedBy" IS NOT NULL AND NEW."decidedBy" IS DISTINCT FROM OLD."decidedBy" THEN RAISE EXCEPTION 'APPROVAL_DECIDER_IMMUTABLE'; END IF;
  IF OLD."decidedAt" IS NOT NULL AND NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt" THEN RAISE EXCEPTION 'APPROVAL_DECIDER_IMMUTABLE'; END IF;

  IF NEW.status <> OLD.status AND NEW.status IN ('approved','rejected') THEN
    IF NEW."decidedBy" IS NULL OR NEW."decidedAt" IS NULL THEN RAISE EXCEPTION 'APPROVAL_DECIDER_REQUIRED'; END IF;
    IF NEW."decidedBy" = NEW."requestedBy" THEN RAISE EXCEPTION 'APPROVAL_SELF_DECISION'; END IF;
    SELECT EXISTS (
      SELECT 1 FROM "User" u
      JOIN "UserRole" ur ON ur."userId" = u.id
      JOIN "Role" r ON r.id = ur."roleId"
      WHERE u.id = NEW."decidedBy" AND u."isActive" AND u."deletedAt" IS NULL AND r.code = 'director'
    ) INTO is_director;
    IF NOT is_director THEN RAISE EXCEPTION 'APPROVAL_DECIDER_INVALID'; END IF;
  END IF;

  IF NEW.status = 'consumed' THEN
    IF NEW."consumedAt" IS NULL OR NEW."consumedBy" IS NULL OR NEW."consumedCommandKey" IS NULL THEN RAISE EXCEPTION 'APPROVAL_CONSUMPTION_INVALID'; END IF;
    IF NEW."consumedBy" = NEW."decidedBy" THEN RAISE EXCEPTION 'APPROVAL_SEPARATION'; END IF;
    IF OLD.status <> 'approved' THEN RAISE EXCEPTION 'APPROVAL_STATUS_TRANSITION'; END IF;
  ELSE
    IF NEW."consumedAt" IS NOT NULL OR NEW."consumedBy" IS NOT NULL OR NEW."consumedCommandKey" IS NOT NULL THEN RAISE EXCEPTION 'APPROVAL_CONSUMPTION_INVALID'; END IF;
  END IF;

  IF OLD.status IN ('rejected','revoked','consumed') THEN
    IF NEW.status <> OLD.status OR NEW."decidedBy" IS DISTINCT FROM OLD."decidedBy" OR NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt"
       OR NEW."consumedAt" IS DISTINCT FROM OLD."consumedAt" OR NEW."consumedBy" IS DISTINCT FROM OLD."consumedBy"
       OR NEW."consumedCommandKey" IS DISTINCT FROM OLD."consumedCommandKey" THEN
      RAISE EXCEPTION 'APPROVAL_STATUS_TRANSITION';
    END IF;
  END IF;

  RETURN NEW;
END $$;
CREATE TRIGGER approval_request_financial_guard BEFORE INSERT OR UPDATE OR DELETE ON "ApprovalRequest"
FOR EACH ROW EXECUTE FUNCTION approval_request_financial_guard();

-- Deferred guard A: a consumed approval must point at the POSTED command that consumed it, and the
-- actual money documents must match the approved binding (not only the total amount).
CREATE FUNCTION approval_consumption_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cmd "FinancialCommand"%ROWTYPE; tx_row "Transaction"%ROWTYPE; doc "FinanceCashDocument"%ROWTYPE; fc "FinanceCredit"%ROWTYPE; rev INTEGER; expected_type TEXT;
BEGIN
  IF NEW.type NOT IN ('supplier_advance','client_refund') OR NEW.status <> 'consumed' THEN RETURN NULL; END IF;
  SELECT * INTO cmd FROM "FinancialCommand" WHERE "idempotencyKey" = NEW."consumedCommandKey";
  expected_type := CASE NEW.type WHEN 'supplier_advance' THEN 'SUPPLIER_ADVANCE' ELSE 'CLIENT_REFUND' END;
  IF NOT FOUND OR cmd.status <> 'POSTED' OR cmd."actorId" <> NEW."consumedBy"
     OR cmd."projectId" IS DISTINCT FROM NEW."projectId" OR cmd."commandType" <> expected_type
     OR cmd."resultJson" IS NULL OR cmd."resultJson"->>'approvalId' IS DISTINCT FROM NEW.id THEN
    RAISE EXCEPTION 'APPROVAL_CONSUMPTION_MISMATCH';
  END IF;

  IF NEW.type = 'supplier_advance' THEN
    SELECT * INTO tx_row FROM "Transaction" WHERE id = cmd."resultId";
    IF NOT FOUND OR tx_row.source <> 'supplier_advance' OR tx_row.type <> 'expense' OR tx_row.status <> 'confirmed'
       OR tx_row."deletedAt" IS NOT NULL OR tx_row."projectId" IS DISTINCT FROM NEW."projectId"
       OR tx_row."counterpartyId" IS DISTINCT FROM NEW."counterpartyId" THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
    IF NEW."binding" IS NULL OR (NEW."binding"->>'projectId') IS DISTINCT FROM NEW."projectId"
       OR (NEW."binding"->>'counterpartyId') IS DISTINCT FROM NEW."counterpartyId"
       OR (NEW."binding"->>'amountKopecks')::bigint <> round(tx_row.amount * 100)::bigint
       OR NEW.amount IS DISTINCT FROM tx_row.amount THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
    SELECT cp."paymentRevision" INTO rev FROM "Counterparty" cp WHERE cp.id = NEW."counterpartyId";
    IF rev IS DISTINCT FROM (NEW."binding"->>'paymentRevision')::int THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
    SELECT * INTO doc FROM "FinanceCashDocument" WHERE "transactionId" = tx_row.id;
    IF NOT FOUND OR doc.kind <> 'SUPPLIER_ADVANCE' OR doc."amountKopecks" <> round(tx_row.amount * 100)::bigint
       OR doc."commandKey" <> cmd."idempotencyKey" OR doc."projectId" IS DISTINCT FROM NEW."projectId"
       OR doc."counterpartyId" IS DISTINCT FROM NEW."counterpartyId" THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
    SELECT * INTO fc FROM "FinanceCredit" WHERE "sourceCashDocumentId" = doc.id;
    IF NOT FOUND OR fc.kind <> 'SUPPLIER_ADVANCE' OR fc."projectId" IS DISTINCT FROM NEW."projectId"
       OR fc."counterpartyId" IS DISTINCT FROM NEW."counterpartyId" OR fc."originalKopecks" <> doc."amountKopecks" THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
  ELSE
    -- client_refund: document must match the approved amount/project; allocation guard arrives with C5.5.3.
    SELECT * INTO doc FROM "FinanceCashDocument" WHERE "commandKey" = cmd."idempotencyKey" AND kind = 'CLIENT_REFUND';
    IF NOT FOUND OR NEW."binding" IS NULL OR doc."amountKopecks" <> (NEW."binding"->>'amountKopecks')::bigint
       OR doc."projectId" IS DISTINCT FROM NEW."projectId" OR doc."counterpartyId" IS NOT NULL THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER approval_consumption_commit_guard AFTER INSERT OR UPDATE ON "ApprovalRequest"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION approval_consumption_commit_guard();

-- Deferred guard B (reverse): new POSTED supplier advances / client refunds cannot bypass approval.
CREATE FUNCTION finance_command_approval_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a "ApprovalRequest"%ROWTYPE; expected TEXT;
BEGIN
  IF NEW.status <> 'POSTED' OR NEW."commandType" NOT IN ('SUPPLIER_ADVANCE','CLIENT_REFUND') THEN RETURN NULL; END IF;
  expected := CASE NEW."commandType" WHEN 'SUPPLIER_ADVANCE' THEN 'supplier_advance' ELSE 'client_refund' END;
  SELECT * INTO a FROM "ApprovalRequest" WHERE "consumedCommandKey" = NEW."idempotencyKey";
  IF NOT FOUND OR a.status <> 'consumed' OR a.type <> expected OR a."projectId" IS DISTINCT FROM NEW."projectId"
     OR a."consumedBy" IS DISTINCT FROM NEW."actorId" OR a."binding" IS NULL
     OR (a."binding"->>'projectId') IS DISTINCT FROM NEW."projectId" THEN
    RAISE EXCEPTION 'FIN_APPROVAL_REQUIRED';
  END IF;
  IF NEW."resultJson" IS NULL OR NEW."resultJson"->>'approvalId' IS DISTINCT FROM a.id THEN RAISE EXCEPTION 'FIN_APPROVAL_REQUIRED'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER finance_command_approval_commit_guard AFTER INSERT OR UPDATE ON "FinancialCommand"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_command_approval_commit_guard();
