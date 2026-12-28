-- FIN-C.5.5.4 remediation C554-R03: deferred supplier-refund guard also verifies resultJson.date = Transaction.date (NULL-safe).
-- Additive replacement of the function from migration114; migration114 is not rewritten.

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
  IF cmd."resultJson"->>'date' IS DISTINCT FROM to_char(tx_row.date, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') THEN RAISE EXCEPTION 'SUPPLIER_REFUND_RESULT_MISMATCH'; END IF;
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
