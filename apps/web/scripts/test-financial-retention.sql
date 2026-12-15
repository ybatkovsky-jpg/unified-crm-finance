-- Run against the disposable CI database after the HTTP pilot, never production.
-- All changes below are rolled back; rejected statements use subtransactions.
BEGIN;
DO $$
DECLARE
  project_id TEXT;
  invoice_id TEXT;
  statement_id TEXT;
  bank_transaction_id TEXT;
  tx_id TEXT;
  draft_id TEXT := 'retention-empty-draft-ci';
  supplier_id TEXT;
  audit_count BIGINT;
  original_revision INTEGER;
  sql_text TEXT;
BEGIN
  SELECT p."id" INTO STRICT project_id FROM "Project" p
    WHERE p."status" = 'completed' AND EXISTS (SELECT 1 FROM "Invoice" i WHERE i."projectId" = p."id")
    ORDER BY p."createdAt" DESC LIMIT 1;
  SELECT "id" INTO STRICT invoice_id FROM "Invoice" WHERE "projectId" = project_id LIMIT 1;
  SELECT "id" INTO STRICT tx_id FROM "Transaction" WHERE "invoiceId" = invoice_id LIMIT 1;
  SELECT bt."id", bt."statementId" INTO STRICT bank_transaction_id, statement_id
    FROM "BankTransaction" bt JOIN "TransactionMatchingAudit" a ON a."bankTransactionId" = bt."id"
    WHERE a."invoiceId" = invoice_id LIMIT 1;

  FOREACH sql_text IN ARRAY ARRAY[
    format('DELETE FROM "Project" WHERE id = %L', project_id),
    format('UPDATE "Project" SET "deletedAt" = now() WHERE id = %L', project_id),
    format('DELETE FROM "Invoice" WHERE id = %L', invoice_id),
    format('DELETE FROM "BankStatement" WHERE id = %L', statement_id),
    format('DELETE FROM "BankTransaction" WHERE id = %L', bank_transaction_id)
  ] LOOP
    BEGIN
      EXECUTE sql_text;
      RAISE EXCEPTION 'retention regression: operation was not rejected: %', sql_text;
    EXCEPTION WHEN foreign_key_violation THEN
      RAISE NOTICE 'Expected retention rejection: %', sql_text;
    END;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM "Project" WHERE id = project_id AND "deletedAt" IS NULL) OR
     NOT EXISTS (SELECT 1 FROM "Invoice" WHERE id = invoice_id) OR
     NOT EXISTS (SELECT 1 FROM "Transaction" WHERE id = tx_id) OR
     NOT EXISTS (SELECT 1 FROM "TransactionMatchingAudit" WHERE "bankTransactionId" = bank_transaction_id)
  THEN RAISE EXCEPTION 'retention regression: financial evidence lost'; END IF;

  INSERT INTO "Project" ("id","externalNumber","name","updatedAt") VALUES (draft_id,draft_id,'Empty draft retention test',now());
  UPDATE "Project" SET "deletedAt" = now() WHERE id = draft_id;
  BEGIN
    INSERT INTO "Invoice" ("id","number","projectId","supplierId","updatedAt")
      SELECT 'retention-orphan-ci','retention-orphan-ci',draft_id,"supplierId",now()
      FROM "Invoice" WHERE id = invoice_id;
    RAISE EXCEPTION 'retention regression: archived project accepted new invoice';
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE NOTICE 'Expected rejection of new financial record for archived project';
  END;
  DELETE FROM "Project" WHERE id = draft_id;
  SELECT "supplierId" INTO STRICT supplier_id FROM "Invoice" WHERE id = invoice_id;
  SELECT count(*) INTO audit_count FROM "AuditLog"
    WHERE "entityType" = 'counterparty' AND "entityId" = supplier_id
      AND action = 'payment_identity_changed' AND "userId" IS NOT NULL
      AND changes->'fields' ? 'bankAccount';
  IF audit_count < 4 THEN RAISE EXCEPTION 'Missing authenticated bank detail audit records: %', audit_count; END IF;
  SELECT "paymentRevision" INTO STRICT original_revision FROM "Counterparty" WHERE id = supplier_id;
  UPDATE "Counterparty" SET "phone" = 'ci-phone-only' WHERE id = supplier_id;
  IF (SELECT "paymentRevision" FROM "Counterparty" WHERE id = supplier_id) <> original_revision
    THEN RAISE EXCEPTION 'Contact-only update unexpectedly changed payment revision'; END IF;
  UPDATE "Counterparty" SET "bankAccount" = '99999999999999991234' WHERE id = supplier_id;
  IF NOT EXISTS (SELECT 1 FROM "AuditLog" WHERE "entityId" = supplier_id
    AND action = 'payment_identity_changed' AND "userId" IS NULL
    AND changes->'after'->>'bankAccount' = '***1234'
    AND (changes->'after'->>'revision')::int = original_revision + 1)
    THEN RAISE EXCEPTION 'Direct database change not audited or masked'; END IF;
  IF EXISTS (SELECT 1 FROM "AuditLog" WHERE "entityId" = supplier_id AND changes::text LIKE '%99999999999999991234%')
    THEN RAISE EXCEPTION 'Full bank account leaked into audit log'; END IF;
  IF (SELECT count(*) FROM "AuditLog" WHERE "entityType" = 'budget' AND "userId" IS NOT NULL AND action IN ('create','update','delete')) < 5
    THEN RAISE EXCEPTION 'Missing authenticated budget audit records'; END IF;
  RAISE NOTICE 'Financial retention, payment and budget audit checks passed';
END $$;
ROLLBACK;
