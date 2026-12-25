-- FIN-C.5.5.4: supplier unused-advance refund hardening. Additive on top of migrations 110-113.

-- Dedicated income category for supplier refunds. If a category with this name/type already exists
-- (even inactive), never insert a duplicate and never auto-activate it: administrator decides.
INSERT INTO "Category" (id, name, type, "order", "isActive", "updatedAt")
SELECT 'fin-supplier-refund-category', 'Возврат от поставщика', 'income', 98, true, now()
WHERE NOT EXISTS (SELECT 1 FROM "Category" WHERE name = 'Возврат от поставщика' AND type = 'income');

-- Deferred supplier-refund linkage/identity/category guard: every REFUND movement on SUPPLIER_ADVANCE
-- must be backed by POSTED SUPPLIER_REFUND command, income Transaction(source=supplier_refund),
-- SUPPLIER_REFUND document, dedicated active income category and the original SUPPLIER_ADVANCE document.
CREATE OR REPLACE FUNCTION finance_supplier_refund_movement_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cmd "FinancialCommand"%ROWTYPE; doc "FinanceCashDocument"%ROWTYPE; tx_row "Transaction"%ROWTYPE; fc "FinanceCredit"%ROWTYPE; src "FinanceCashDocument"%ROWTYPE; src_tx "Transaction"%ROWTYPE;
BEGIN
  IF NEW.kind <> 'REFUND' THEN RETURN NULL; END IF;
  SELECT * INTO fc FROM "FinanceCredit" WHERE id = NEW."creditId";
  IF NOT FOUND OR fc.kind <> 'SUPPLIER_ADVANCE' THEN RETURN NULL; END IF;

  SELECT * INTO cmd FROM "FinancialCommand" WHERE "idempotencyKey" = NEW."commandKey";
  IF NOT FOUND OR cmd."commandType" IS DISTINCT FROM 'SUPPLIER_REFUND' OR cmd.status IS DISTINCT FROM 'POSTED'
     OR cmd."resultKind" IS DISTINCT FROM 'SUPPLIER_REFUND' OR cmd."resultJson" IS NULL THEN RAISE EXCEPTION 'SUPPLIER_REFUND_COMMAND_INVALID'; END IF;
  IF cmd."resultId" IS DISTINCT FROM NEW.id
     OR cmd."resultJson"->>'movementId' IS DISTINCT FROM NEW.id
     OR cmd."resultJson"->>'cashDocumentId' IS DISTINCT FROM NEW."cashDocumentId"
     OR cmd."resultJson"->>'creditId' IS DISTINCT FROM NEW."creditId" THEN RAISE EXCEPTION 'SUPPLIER_REFUND_RESULT_MISMATCH'; END IF;

  SELECT * INTO doc FROM "FinanceCashDocument" WHERE id = NEW."cashDocumentId";
  IF NOT FOUND OR doc.kind IS DISTINCT FROM 'SUPPLIER_REFUND' OR doc."commandKey" IS DISTINCT FROM NEW."commandKey"
     OR doc."amountKopecks" IS DISTINCT FROM NEW."amountKopecks" OR doc."projectId" IS DISTINCT FROM fc."projectId"
     OR doc."counterpartyId" IS DISTINCT FROM fc."counterpartyId" THEN RAISE EXCEPTION 'SUPPLIER_REFUND_DOC_MISMATCH'; END IF;

  SELECT * INTO tx_row FROM "Transaction" WHERE id = doc."transactionId";
  IF NOT FOUND OR tx_row.source IS DISTINCT FROM 'supplier_refund' OR tx_row.type IS DISTINCT FROM 'income'
     OR tx_row.status IS DISTINCT FROM 'confirmed' OR tx_row."deletedAt" IS NOT NULL
     OR tx_row."projectId" IS DISTINCT FROM doc."projectId" OR tx_row."counterpartyId" IS DISTINCT FROM doc."counterpartyId"
     OR round(tx_row.amount * 100)::bigint IS DISTINCT FROM doc."amountKopecks"
     OR tx_row."externalId" IS DISTINCT FROM cmd."idempotencyKey"
     OR tx_row.id IS DISTINCT FROM (cmd."resultJson"->>'transactionId') THEN RAISE EXCEPTION 'SUPPLIER_REFUND_TRANSACTION_MISMATCH'; END IF;
  IF NOT EXISTS (SELECT 1 FROM "Category" c WHERE c.id = tx_row."categoryId" AND c.name = 'Возврат от поставщика' AND c.type = 'income' AND c."isActive") THEN
    RAISE EXCEPTION 'SUPPLIER_REFUND_CATEGORY_INVALID';
  END IF;

  IF fc."projectId" IS DISTINCT FROM doc."projectId" OR fc."counterpartyId" IS DISTINCT FROM doc."counterpartyId" THEN RAISE EXCEPTION 'SUPPLIER_REFUND_CREDIT_SCOPE'; END IF;
  IF cmd."resultJson"->>'amountKopecks' IS DISTINCT FROM doc."amountKopecks"::text
     OR cmd."resultJson"->>'creditRemainingKopecks' IS DISTINCT FROM fc."remainingKopecks"::text
     OR cmd."resultJson"->>'sourceCashDocumentId' IS DISTINCT FROM fc."sourceCashDocumentId" THEN RAISE EXCEPTION 'SUPPLIER_REFUND_RESULT_MISMATCH'; END IF;

  SELECT * INTO src FROM "FinanceCashDocument" WHERE id = fc."sourceCashDocumentId";
  IF NOT FOUND OR src.kind IS DISTINCT FROM 'SUPPLIER_ADVANCE' OR src."projectId" IS DISTINCT FROM fc."projectId"
     OR src."counterpartyId" IS DISTINCT FROM fc."counterpartyId" OR src."amountKopecks" IS DISTINCT FROM fc."originalKopecks" THEN RAISE EXCEPTION 'SUPPLIER_REFUND_SOURCE_DOC_MISMATCH'; END IF;
  SELECT * INTO src_tx FROM "Transaction" WHERE id = src."transactionId";
  IF NOT FOUND OR src_tx.source IS DISTINCT FROM 'supplier_advance' OR src_tx.type IS DISTINCT FROM 'expense'
     OR src_tx.status IS DISTINCT FROM 'confirmed' OR src_tx."deletedAt" IS NOT NULL THEN RAISE EXCEPTION 'SUPPLIER_REFUND_SOURCE_DOC_MISMATCH'; END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER finance_supplier_refund_movement_commit_guard
AFTER INSERT ON "FinanceCreditMovement" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION finance_supplier_refund_movement_commit_guard();
