-- FIN-C.5.2 remediation R01-R06. Migration106 is frozen; this is additive hardening.
CREATE OR REPLACE FUNCTION finance_cash_document_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cash "Transaction"%ROWTYPE; expected_source TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(19261216,45);
  IF EXISTS(SELECT 1 FROM "PeriodClose" WHERE period=NEW."periodKey" AND "isClosed") THEN RAISE EXCEPTION 'CRM_PERIOD_CLOSED: cash document % is closed',NEW."periodKey"; END IF;
  IF NEW."periodKey"<>to_char(NEW."businessDate",'YYYY-MM') THEN RAISE EXCEPTION 'FIN_CASH_DOCUMENT_PERIOD'; END IF;
  SELECT * INTO cash FROM "Transaction" WHERE id=NEW."transactionId" FOR UPDATE;
  IF NOT FOUND OR cash.status<>'confirmed' OR cash."deletedAt" IS NOT NULL OR cash."invoiceId" IS NOT NULL THEN RAISE EXCEPTION 'FIN_CASH_DOCUMENT_TRANSACTION'; END IF;
  expected_source:=CASE NEW.kind WHEN 'CLIENT_RECEIPT' THEN 'client_receipt' WHEN 'CLIENT_REFUND' THEN 'client_refund' WHEN 'SUPPLIER_ADVANCE' THEN 'supplier_advance' ELSE 'supplier_refund' END;
  IF cash.source<>expected_source OR cash."externalId" IS DISTINCT FROM NEW."commandKey" THEN RAISE EXCEPTION 'FIN_CASH_DOCUMENT_SOURCE'; END IF;
  IF (NEW.kind IN ('CLIENT_RECEIPT','SUPPLIER_REFUND') AND cash.type<>'income') OR (NEW.kind IN ('CLIENT_REFUND','SUPPLIER_ADVANCE') AND cash.type<>'expense') THEN RAISE EXCEPTION 'FIN_CASH_DOCUMENT_DIRECTION'; END IF;
  IF round(cash.amount*100)::bigint<>NEW."amountKopecks" OR cash."projectId" IS DISTINCT FROM NEW."projectId" OR cash."counterpartyId" IS DISTINCT FROM NEW."counterpartyId" THEN RAISE EXCEPTION 'FIN_CASH_DOCUMENT_IDENTITY'; END IF;
  IF (cash.date + interval '10 hours')::date <> NEW."businessDate" OR to_char(cash.date + interval '10 hours','YYYY-MM')<>NEW."periodKey" THEN RAISE EXCEPTION 'FIN_CASH_DOCUMENT_PERIOD'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION finance_credit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE src "FinanceCashDocument"%ROWTYPE; expected_kind TEXT;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'FIN_CREDIT_IMMUTABLE'; END IF;
  IF TG_OP='INSERT' THEN
    SELECT * INTO src FROM "FinanceCashDocument" WHERE id=NEW."sourceCashDocumentId";
    IF NOT FOUND THEN RAISE EXCEPTION 'FIN_CREDIT_SOURCE_MISMATCH'; END IF;
    IF NEW.kind='CLIENT_OVERPAYMENT' THEN expected_kind:='CLIENT_RECEIPT'; ELSE expected_kind:='SUPPLIER_ADVANCE'; END IF;
    IF src."projectId"<>NEW."projectId" OR src.kind<>expected_kind OR NEW."counterpartyId" IS DISTINCT FROM src."counterpartyId" OR NEW."originalKopecks">src."amountKopecks" THEN RAISE EXCEPTION 'FIN_CREDIT_SOURCE_MISMATCH'; END IF;
    IF NEW.kind='SUPPLIER_ADVANCE' AND NEW."originalKopecks"<>src."amountKopecks" THEN RAISE EXCEPTION 'FIN_CREDIT_SOURCE_MISMATCH'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.id<>OLD.id OR NEW.kind<>OLD.kind OR NEW."projectId"<>OLD."projectId" OR NEW."counterpartyId" IS DISTINCT FROM OLD."counterpartyId" OR NEW."originalKopecks"<>OLD."originalKopecks" OR NEW."sourceCashDocumentId"<>OLD."sourceCashDocumentId" OR NEW."commandKey"<>OLD."commandKey" OR NEW."createdBy"<>OLD."createdBy" OR NEW."createdAt"<>OLD."createdAt" THEN RAISE EXCEPTION 'FIN_CREDIT_IMMUTABLE'; END IF;
  IF NEW."remainingKopecks">OLD."remainingKopecks" THEN RAISE EXCEPTION 'FIN_CREDIT_BALANCE_INCREASE'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION finance_credit_movement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c "FinanceCredit"%ROWTYPE; cash "FinanceCashDocument"%ROWTYPE; obj_project TEXT; obj_counterparty TEXT; obj_status TEXT; obj_total BIGINT; obj_paid BIGINT; obj_applied BIGINT; obj_outstanding BIGINT; obj_planned BIGINT; obj_received BIGINT;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(19261216,45);
  IF EXISTS(SELECT 1 FROM "PeriodClose" WHERE period=NEW."periodKey" AND "isClosed") THEN RAISE EXCEPTION 'CRM_PERIOD_CLOSED: credit movement % is closed',NEW."periodKey"; END IF;
  IF NEW."periodKey"<>to_char(NEW."businessDate",'YYYY-MM') THEN RAISE EXCEPTION 'FIN_CREDIT_PERIOD_INVALID'; END IF;
  SELECT * INTO c FROM "FinanceCredit" WHERE id=NEW."creditId" FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIN_CREDIT_NOT_FOUND'; END IF;
  IF c.status='CLOSED' OR c."remainingKopecks"=0 OR NEW."amountKopecks">c."remainingKopecks" THEN RAISE EXCEPTION 'FIN_CREDIT_INSUFFICIENT'; END IF;
  IF NEW.kind='REFUND' THEN
    SELECT * INTO cash FROM "FinanceCashDocument" WHERE id=NEW."cashDocumentId";
    IF NOT FOUND OR NEW."amountKopecks"<>cash."amountKopecks" OR cash."projectId"<>c."projectId" OR cash."counterpartyId" IS DISTINCT FROM c."counterpartyId" OR (c.kind='CLIENT_OVERPAYMENT' AND cash.kind<>'CLIENT_REFUND') OR (c.kind='SUPPLIER_ADVANCE' AND cash.kind<>'SUPPLIER_REFUND') THEN RAISE EXCEPTION 'FIN_CREDIT_REFUND_MISMATCH'; END IF;
    IF cash."periodKey"<>NEW."periodKey" OR cash."businessDate"<>NEW."businessDate" THEN RAISE EXCEPTION 'FIN_CREDIT_PERIOD_MISMATCH'; END IF;
  ELSE
    IF c.kind='CLIENT_OVERPAYMENT' AND NEW."targetType"='PAYMENT_STAGE' THEN
      SELECT pp."projectId",NULL,pp."status",round(pp."plannedAmount"*100)::bigint,round(pp."receivedAmount"*100)::bigint INTO obj_project,obj_counterparty,obj_status,obj_planned,obj_received FROM "ProjectPayment" pp WHERE pp.id=NEW."targetPaymentId" FOR UPDATE;
      IF NOT FOUND OR obj_project IS DISTINCT FROM c."projectId" THEN RAISE EXCEPTION 'FIN_CREDIT_OFFSET_SCOPE'; END IF;
      SELECT COALESCE(sum("amountKopecks"),0)::bigint INTO obj_applied FROM "FinanceCreditMovement" WHERE "targetPaymentId"=NEW."targetPaymentId" AND "targetType"='PAYMENT_STAGE';
      obj_outstanding := GREATEST(obj_planned-obj_received-obj_applied,0);
    ELSIF c.kind='SUPPLIER_ADVANCE' AND NEW."targetType"='INVOICE' THEN
      SELECT i."projectId",i."supplierId",i.status,round(i."totalAmount"*100)::bigint INTO obj_project,obj_counterparty,obj_status,obj_total FROM "Invoice" i WHERE i.id=NEW."targetInvoiceId" FOR UPDATE;
      IF NOT FOUND OR obj_project IS DISTINCT FROM c."projectId" OR obj_counterparty IS DISTINCT FROM c."counterpartyId" THEN RAISE EXCEPTION 'FIN_CREDIT_OFFSET_SCOPE'; END IF;
      IF obj_status<>'approved' THEN RAISE EXCEPTION 'FIN_CREDIT_OFFSET_TARGET'; END IF;
      SELECT COALESCE(sum(round(t.amount*100)::bigint),0)::bigint INTO obj_paid FROM "Transaction" t WHERE t."invoiceId"=NEW."targetInvoiceId" AND t.type='expense' AND t.status='confirmed' AND t."deletedAt" IS NULL;
      SELECT COALESCE(sum("amountKopecks"),0)::bigint INTO obj_applied FROM "FinanceCreditMovement" WHERE "targetInvoiceId"=NEW."targetInvoiceId" AND "targetType"='INVOICE';
      obj_outstanding := GREATEST(obj_total-obj_paid-obj_applied,0);
    ELSE RAISE EXCEPTION 'FIN_CREDIT_OFFSET_TARGET'; END IF;
    IF NEW."amountKopecks">obj_outstanding THEN RAISE EXCEPTION 'FIN_CREDIT_OFFSET_EXCEEDS_TARGET'; END IF;
  END IF;
  RETURN NEW;
END $$;

-- R03: protect cash Transaction linked by explicit document (typed source is non-manual, plus explicit guard for UPDATE/DELETE/TRUNCATE).
CREATE FUNCTION finance_cash_document_transaction_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF EXISTS(SELECT 1 FROM "FinanceCashDocument" d WHERE d."transactionId"=OLD.id) THEN RAISE EXCEPTION 'FIN_CASH_DOCUMENT_CASH_IMMUTABLE'; END IF; IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
CREATE TRIGGER finance_cash_document_transaction_immutable BEFORE UPDATE OR DELETE ON "Transaction" FOR EACH ROW EXECUTE FUNCTION finance_cash_document_transaction_immutable();
CREATE FUNCTION finance_cash_document_transaction_no_truncate() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF EXISTS(SELECT 1 FROM "FinanceCashDocument") THEN RAISE EXCEPTION 'FIN_CASH_DOCUMENT_CASH_IMMUTABLE'; END IF; RETURN NULL; END $$;
CREATE TRIGGER finance_cash_document_transaction_no_truncate BEFORE TRUNCATE ON "Transaction" FOR EACH STATEMENT EXECUTE FUNCTION finance_cash_document_transaction_no_truncate();

-- R01/R02: deferred reverse integrity for refunds and supplier advances.
CREATE FUNCTION finance_cash_document_reverse_c56_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cnt INTEGER; c "FinanceCredit"%ROWTYPE;
BEGIN
  IF NEW.kind IN ('CLIENT_REFUND','SUPPLIER_REFUND') THEN
    SELECT count(*) INTO cnt FROM "FinanceCreditMovement" m JOIN "FinanceCredit" fc ON fc.id=m."creditId" WHERE m."cashDocumentId"=NEW.id AND m.kind='REFUND' AND ((NEW.kind='CLIENT_REFUND' AND fc.kind='CLIENT_OVERPAYMENT') OR (NEW.kind='SUPPLIER_REFUND' AND fc.kind='SUPPLIER_ADVANCE'));
    IF cnt<>1 THEN RAISE EXCEPTION 'FIN_REFUND_MOVEMENT_REQUIRED'; END IF;
  ELSIF NEW.kind='SUPPLIER_ADVANCE' THEN
    SELECT * INTO c FROM "FinanceCredit" WHERE "sourceCashDocumentId"=NEW.id AND kind='SUPPLIER_ADVANCE';
    IF NOT FOUND OR c."originalKopecks"<>NEW."amountKopecks" THEN RAISE EXCEPTION 'FIN_SUPPLIER_ADVANCE_CREDIT_REQUIRED'; END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER finance_cash_document_reverse_c56_guard AFTER INSERT ON "FinanceCashDocument" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_cash_document_reverse_c56_guard();

-- R06: command purpose/project/actor must match the linked financial record at COMMIT.
CREATE FUNCTION finance_credit_command_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cmd_status TEXT; cmd_project TEXT; cmd_actor TEXT; cmd_type TEXT; expected_project TEXT; expected_actor TEXT; allowed TEXT[];
BEGIN
  IF TG_TABLE_NAME='FinanceCashDocument' THEN
    SELECT status,"projectId","actorId","commandType" INTO cmd_status,cmd_project,cmd_actor,cmd_type FROM "FinancialCommand" WHERE "idempotencyKey"=NEW."commandKey";
    expected_project:=NEW."projectId"; expected_actor:=NEW."createdBy";
    allowed:=ARRAY[CASE NEW.kind WHEN 'CLIENT_RECEIPT' THEN 'CLIENT_RECEIPT' WHEN 'CLIENT_REFUND' THEN 'CLIENT_REFUND' WHEN 'SUPPLIER_ADVANCE' THEN 'SUPPLIER_ADVANCE' ELSE 'SUPPLIER_REFUND' END];
  ELSIF TG_TABLE_NAME='FinanceCredit' THEN
    SELECT status,"projectId","actorId","commandType" INTO cmd_status,cmd_project,cmd_actor,cmd_type FROM "FinancialCommand" WHERE "idempotencyKey"=NEW."commandKey";
    expected_project:=NEW."projectId"; expected_actor:=NEW."createdBy";
    IF NEW.kind='SUPPLIER_ADVANCE' THEN allowed:=ARRAY['SUPPLIER_ADVANCE','FINANCE_CREDIT_CREATE']; ELSE allowed:=ARRAY['FINANCE_CREDIT_CREATE','CLIENT_RECEIPT']; END IF;
  ELSE
    SELECT status,"projectId","actorId","commandType" INTO cmd_status,cmd_project,cmd_actor,cmd_type FROM "FinancialCommand" WHERE "idempotencyKey"=NEW."commandKey";
    SELECT "projectId","createdBy" INTO expected_project,expected_actor FROM "FinanceCredit" WHERE id=NEW."creditId";
    IF NEW.kind='OFFSET' THEN allowed:=ARRAY['FINANCE_CREDIT_OFFSET']; ELSIF EXISTS(SELECT 1 FROM "FinanceCredit" WHERE id=NEW."creditId" AND kind='CLIENT_OVERPAYMENT') THEN allowed:=ARRAY['CLIENT_REFUND']; ELSE allowed:=ARRAY['SUPPLIER_REFUND']; END IF;
  END IF;
  IF cmd_status<>'POSTED' OR cmd_project IS DISTINCT FROM expected_project OR cmd_actor<>expected_actor OR NOT (cmd_type=ANY(allowed)) THEN RAISE EXCEPTION 'FIN_CREDIT_COMMAND_MISMATCH'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER finance_cash_document_command_commit_guard AFTER INSERT ON "FinanceCashDocument" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_credit_command_commit_guard();
CREATE CONSTRAINT TRIGGER finance_credit_command_commit_guard AFTER INSERT ON "FinanceCredit" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_credit_command_commit_guard();
CREATE CONSTRAINT TRIGGER finance_credit_movement_command_commit_guard AFTER INSERT ON "FinanceCreditMovement" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_credit_command_commit_guard();
