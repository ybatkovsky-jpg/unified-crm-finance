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
  IF NOT EXISTS (SELECT 1 FROM "CashFlowPayment" WHERE "invoiceId" = invoice_id AND status='paid' AND amount=55000)
    THEN RAISE EXCEPTION 'Calendar did not realize paid invoice'; END IF;
  IF (SELECT count(*) FROM "AuditLog" WHERE "entityType"='cashflow_payment' AND action='realize' AND "userId" IS NOT NULL) < 3
    THEN RAISE EXCEPTION 'Missing calendar realization audit'; END IF;
  BEGIN
    UPDATE "CashFlowPayment" SET status='planned' WHERE "invoiceId"=invoice_id AND status='paid';
    RAISE EXCEPTION 'Paid calendar plan was reopened';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'Expected calendar immutability rejection'; END;
  BEGIN
    INSERT INTO "CashFlowPayment" ("id","date","amount","type","status","updatedAt")
      VALUES ('fake-paid-ci',now(),100,'expense','paid',now());
    RAISE EXCEPTION 'Fictitious paid calendar entry accepted';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'Expected rejection of fictitious paid plan'; END;
  BEGIN
    UPDATE "Category" SET "type"='income' WHERE id=(SELECT "categoryId" FROM "Transaction" WHERE id=tx_id);
    RAISE EXCEPTION 'Referenced category direction was changed';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'Expected referenced category direction rejection'; END;
  BEGIN
    UPDATE "Category" SET "isActive"=false WHERE id=(SELECT "categoryId" FROM "Transaction" WHERE id=tx_id);
    RAISE EXCEPTION 'Referenced category was disabled';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'Expected referenced category deactivation rejection'; END;
  IF (SELECT count(*) FROM "AuditLog" WHERE "entityType"='category' AND "userId" IS NOT NULL AND action IN ('create','update','deactivate')) < 5
    THEN RAISE EXCEPTION 'Missing authenticated category audit records'; END IF;
  FOREACH sql_text IN ARRAY ARRAY[
    format('UPDATE "Transaction" SET amount=1 WHERE id=%L',tx_id),
    format('UPDATE "Transaction" SET "deletedAt"=now() WHERE id=%L',tx_id),
    format('DELETE FROM "Transaction" WHERE id=%L',tx_id),
    format('UPDATE "DesignerBonus" SET amount=1 WHERE "projectId"=%L',project_id),
    format('DELETE FROM "DesignerBonus" WHERE "projectId"=%L',project_id)
  ] LOOP
    BEGIN
      EXECUTE sql_text;
      RAISE EXCEPTION 'Immutable evidence mutation accepted: %',sql_text;
    EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'Expected evidence rejection: %',sql_text;
    END;
  END LOOP;
  IF (SELECT count(*) FROM "AuditLog" a JOIN "DesignerBonus" b ON b.id=a."entityId"
      WHERE b."projectId"=project_id AND a."entityType"='designer_bonus' AND a.action='mark_paid' AND a."userId" IS NOT NULL) <> 1
    THEN RAISE EXCEPTION 'Bonus payout audit missing or duplicated'; END IF;
  IF NOT EXISTS(SELECT 1 FROM "DesignerBonus" WHERE "projectId"=project_id AND status='paid' AND amount=10000 AND "paidAt" IS NOT NULL)
    THEN RAISE EXCEPTION 'Bonus evidence changed'; END IF;
  IF NOT EXISTS(SELECT 1 FROM "AuditLog" a JOIN "Transaction" t ON a."entityId"=t.id
    WHERE a."entityType"='transaction' AND a.action='update' AND a."userId"=t."createdBy"
      AND t.description='Проверка аудита ручной операции' AND a.metadata->>'reason'='Уточнение суммы'
      AND (a.changes->'before'->>'amount')::numeric=125.25 AND (a.changes->'after'->>'amount')::numeric=126.25)
    THEN RAISE EXCEPTION 'Missing authenticated correction evidence'; END IF;
  IF NOT EXISTS(SELECT 1 FROM "AuditLog" a JOIN "Transaction" t ON a."entityId"=t.id
    WHERE a."entityType"='transaction' AND a.action='soft_delete' AND a."userId"=t."createdBy"
      AND t.description='Проверка аудита ручной операции' AND a.metadata->>'reason'='Тестовая операция отменена'
      AND a.changes->'after'->>'deletedAt' IS NOT NULL)
    THEN RAISE EXCEPTION 'Missing authenticated deletion evidence'; END IF;
  BEGIN
    DELETE FROM "AuditLog" WHERE "entityType"='transaction' AND "entityId"=tx_id;
    RAISE EXCEPTION 'Financial audit deletion accepted';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'Expected append-only audit deletion rejection'; END;
  BEGIN
    UPDATE "AuditLog" SET action='forged' WHERE "entityType"='transaction' AND "entityId"=tx_id;
    RAISE EXCEPTION 'Financial audit mutation accepted';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'Expected append-only audit mutation rejection'; END;
  RAISE NOTICE 'Financial retention, payment, budget, cashflow, category, bonus and transaction audit checks passed';
END $$;
ROLLBACK;
