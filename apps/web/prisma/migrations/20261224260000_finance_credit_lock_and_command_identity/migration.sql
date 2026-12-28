-- FIN-C.5.2 R07/R08: target-first locking and movement actor/command identity.
CREATE UNIQUE INDEX "FinanceCreditMovement_commandKey_key" ON "FinanceCreditMovement"("commandKey");

CREATE OR REPLACE FUNCTION finance_credit_movement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c "FinanceCredit"%ROWTYPE; preview "FinanceCredit"%ROWTYPE; cash "FinanceCashDocument"%ROWTYPE; obj_project TEXT; obj_counterparty TEXT; obj_status TEXT; obj_total BIGINT; obj_paid BIGINT; obj_applied BIGINT; obj_outstanding BIGINT; obj_planned BIGINT; obj_received BIGINT;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(19261216,45);
  IF EXISTS(SELECT 1 FROM "PeriodClose" WHERE period=NEW."periodKey" AND "isClosed") THEN RAISE EXCEPTION 'CRM_PERIOD_CLOSED: credit movement % is closed',NEW."periodKey"; END IF;
  IF NEW."periodKey"<>to_char(NEW."businessDate",'YYYY-MM') THEN RAISE EXCEPTION 'FIN_CREDIT_PERIOD_INVALID'; END IF;
  -- Preview immutable credit scope without locking it; domain target/cash is always locked BEFORE credit.
  SELECT * INTO preview FROM "FinanceCredit" WHERE id=NEW."creditId";
  IF NOT FOUND THEN RAISE EXCEPTION 'FIN_CREDIT_NOT_FOUND'; END IF;
  IF NEW.kind='REFUND' THEN
    SELECT * INTO cash FROM "FinanceCashDocument" WHERE id=NEW."cashDocumentId" FOR UPDATE;
    IF NOT FOUND OR NEW."amountKopecks"<>cash."amountKopecks" OR cash."projectId"<>preview."projectId" OR cash."counterpartyId" IS DISTINCT FROM preview."counterpartyId" OR (preview.kind='CLIENT_OVERPAYMENT' AND cash.kind<>'CLIENT_REFUND') OR (preview.kind='SUPPLIER_ADVANCE' AND cash.kind<>'SUPPLIER_REFUND') THEN RAISE EXCEPTION 'FIN_CREDIT_REFUND_MISMATCH'; END IF;
    IF cash."periodKey"<>NEW."periodKey" OR cash."businessDate"<>NEW."businessDate" THEN RAISE EXCEPTION 'FIN_CREDIT_PERIOD_MISMATCH'; END IF;
    IF cash."commandKey"<>NEW."commandKey" OR cash."createdBy"<>NEW."createdBy" THEN RAISE EXCEPTION 'FIN_CREDIT_REFUND_COMMAND_MISMATCH'; END IF;
  ELSE
    IF preview.kind='CLIENT_OVERPAYMENT' AND NEW."targetType"='PAYMENT_STAGE' THEN
      SELECT pp."projectId",NULL,pp."status",round(pp."plannedAmount"*100)::bigint,round(pp."receivedAmount"*100)::bigint INTO obj_project,obj_counterparty,obj_status,obj_planned,obj_received FROM "ProjectPayment" pp WHERE pp.id=NEW."targetPaymentId" FOR UPDATE;
      IF NOT FOUND OR obj_project IS DISTINCT FROM preview."projectId" THEN RAISE EXCEPTION 'FIN_CREDIT_OFFSET_SCOPE'; END IF;
      SELECT COALESCE(sum("amountKopecks"),0)::bigint INTO obj_applied FROM "FinanceCreditMovement" WHERE "targetPaymentId"=NEW."targetPaymentId" AND "targetType"='PAYMENT_STAGE';
      obj_outstanding := GREATEST(obj_planned-obj_received-obj_applied,0);
    ELSIF preview.kind='SUPPLIER_ADVANCE' AND NEW."targetType"='INVOICE' THEN
      SELECT i."projectId",i."supplierId",i.status,round(i."totalAmount"*100)::bigint INTO obj_project,obj_counterparty,obj_status,obj_total FROM "Invoice" i WHERE i.id=NEW."targetInvoiceId" FOR UPDATE;
      IF NOT FOUND OR obj_project IS DISTINCT FROM preview."projectId" OR obj_counterparty IS DISTINCT FROM preview."counterpartyId" THEN RAISE EXCEPTION 'FIN_CREDIT_OFFSET_SCOPE'; END IF;
      IF obj_status<>'approved' THEN RAISE EXCEPTION 'FIN_CREDIT_OFFSET_TARGET'; END IF;
      SELECT COALESCE(sum(round(t.amount*100)::bigint),0)::bigint INTO obj_paid FROM "Transaction" t WHERE t."invoiceId"=NEW."targetInvoiceId" AND t.type='expense' AND t.status='confirmed' AND t."deletedAt" IS NULL;
      SELECT COALESCE(sum("amountKopecks"),0)::bigint INTO obj_applied FROM "FinanceCreditMovement" WHERE "targetInvoiceId"=NEW."targetInvoiceId" AND "targetType"='INVOICE';
      obj_outstanding := GREATEST(obj_total-obj_paid-obj_applied,0);
    ELSE RAISE EXCEPTION 'FIN_CREDIT_OFFSET_TARGET'; END IF;
    IF NEW."amountKopecks">obj_outstanding THEN RAISE EXCEPTION 'FIN_CREDIT_OFFSET_EXCEEDS_TARGET'; END IF;
  END IF;
  SELECT * INTO c FROM "FinanceCredit" WHERE id=NEW."creditId" FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIN_CREDIT_NOT_FOUND'; END IF;
  IF c.status='CLOSED' OR c."remainingKopecks"=0 OR NEW."amountKopecks">c."remainingKopecks" THEN RAISE EXCEPTION 'FIN_CREDIT_INSUFFICIENT'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION finance_credit_command_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
    SELECT "projectId" INTO expected_project FROM "FinanceCredit" WHERE id=NEW."creditId";
    expected_actor:=NEW."createdBy";
    IF NEW.kind='OFFSET' THEN allowed:=ARRAY['FINANCE_CREDIT_OFFSET']; ELSIF EXISTS(SELECT 1 FROM "FinanceCredit" WHERE id=NEW."creditId" AND kind='CLIENT_OVERPAYMENT') THEN allowed:=ARRAY['CLIENT_REFUND']; ELSE allowed:=ARRAY['SUPPLIER_REFUND']; END IF;
  END IF;
  IF cmd_status<>'POSTED' OR cmd_project IS DISTINCT FROM expected_project OR cmd_actor<>expected_actor OR NOT (cmd_type=ANY(allowed)) THEN RAISE EXCEPTION 'FIN_CREDIT_COMMAND_MISMATCH'; END IF;
  RETURN NULL;
END $$;
