-- FIN-C.5.5.5A — DB foundation for distributed client-advance refunds.
-- Additive on top of migrations 110–115; prior migrations are not rewritten.
-- RELEASE movements, append-only ProjectPaymentRefund, partial uniqueness, allocation guards and history protection.

-- 1. FinanceCreditMovement: allow RELEASE (client overpayment only; target PAYMENT_STAGE; no cash document).
ALTER TABLE "FinanceCreditMovement" DROP CONSTRAINT "FinanceCreditMovement_kind_check";
ALTER TABLE "FinanceCreditMovement" ADD CONSTRAINT "FinanceCreditMovement_kind_check" CHECK (kind IN ('REFUND','OFFSET','RELEASE'));
ALTER TABLE "FinanceCreditMovement" DROP CONSTRAINT "FinanceCreditMovement_check";
ALTER TABLE "FinanceCreditMovement" ADD CONSTRAINT "FinanceCreditMovement_check" CHECK (
  (kind = 'REFUND' AND "cashDocumentId" IS NOT NULL AND "targetType" IS NULL AND "targetPaymentId" IS NULL AND "targetInvoiceId" IS NULL)
  OR (kind = 'OFFSET' AND "cashDocumentId" IS NULL AND (
       ("targetType" = 'PAYMENT_STAGE' AND "targetPaymentId" IS NOT NULL AND "targetInvoiceId" IS NULL)
       OR ("targetType" = 'INVOICE' AND "targetInvoiceId" IS NOT NULL AND "targetPaymentId" IS NULL)))
  OR (kind = 'RELEASE' AND "cashDocumentId" IS NULL AND "targetType" = 'PAYMENT_STAGE' AND "targetPaymentId" IS NOT NULL AND "targetInvoiceId" IS NULL)
);

DROP INDEX "FinanceCreditMovement_commandKey_key";
CREATE UNIQUE INDEX "FinanceCreditMovement_command_single_idx" ON "FinanceCreditMovement"("commandKey") WHERE kind IN ('OFFSET','REFUND');
CREATE UNIQUE INDEX "FinanceCreditMovement_command_release_stage_idx" ON "FinanceCreditMovement"("commandKey","targetPaymentId") WHERE kind = 'RELEASE';
CREATE INDEX "FinanceCreditMovement_credit_stage_kind_idx" ON "FinanceCreditMovement"("creditId","targetPaymentId","kind");

-- 2. Append-only allocation table for direct client-stage refunds (D01).
CREATE TABLE "ProjectPaymentRefund" (
  id TEXT NOT NULL PRIMARY KEY,
  "cashDocumentId" TEXT NOT NULL REFERENCES "FinanceCashDocument"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "targetPaymentId" TEXT NOT NULL REFERENCES "ProjectPayment"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "projectId" TEXT NOT NULL REFERENCES "Project"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "amountKopecks" BIGINT NOT NULL CHECK ("amountKopecks" > 0),
  "businessDate" DATE NOT NULL,
  "periodKey" CHAR(7) NOT NULL,
  "commandKey" TEXT NOT NULL REFERENCES "FinancialCommand"("idempotencyKey") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "createdBy" TEXT NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("cashDocumentId","targetPaymentId")
);
CREATE INDEX "ProjectPaymentRefund_projectId_idx" ON "ProjectPaymentRefund"("projectId");
CREATE INDEX "ProjectPaymentRefund_targetPaymentId_idx" ON "ProjectPaymentRefund"("targetPaymentId");
CREATE INDEX "ProjectPaymentRefund_commandKey_idx" ON "ProjectPaymentRefund"("commandKey");

CREATE FUNCTION finance_payment_refund_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'FIN_PAYMENT_REFUND_IMMUTABLE'; END $$;
CREATE TRIGGER finance_payment_refund_immutable BEFORE UPDATE OR DELETE ON "ProjectPaymentRefund" FOR EACH ROW EXECUTE FUNCTION finance_payment_refund_immutable();
CREATE TRIGGER finance_payment_refund_no_truncate BEFORE TRUNCATE ON "ProjectPaymentRefund" FOR EACH STATEMENT EXECUTE FUNCTION finance_payment_refund_immutable();

CREATE FUNCTION finance_payment_refund_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pp "ProjectPayment"%ROWTYPE; doc "FinanceCashDocument"%ROWTYPE; proj "Project"%ROWTYPE;
BEGIN
  -- R07: direct DML into ProjectPaymentRefund must take the same F3 shared period lock before any domain lock.
  PERFORM pg_advisory_xact_lock_shared(19261216,45);
  SELECT * INTO pp FROM "ProjectPayment" WHERE id = NEW."targetPaymentId" FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIN_PAYMENT_REFUND_TARGET'; END IF;
  SELECT * INTO doc FROM "FinanceCashDocument" WHERE id = NEW."cashDocumentId" FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIN_PAYMENT_REFUND_DOCUMENT'; END IF;
  IF doc.kind <> 'CLIENT_REFUND' OR doc."commandKey" <> NEW."commandKey" OR doc."createdBy" <> NEW."createdBy"
     OR doc."projectId" <> NEW."projectId" OR pp."projectId" <> NEW."projectId"
     OR doc."businessDate" <> NEW."businessDate" OR doc."periodKey" <> NEW."periodKey" THEN
    RAISE EXCEPTION 'FIN_PAYMENT_REFUND_MISMATCH';
  END IF;
  SELECT * INTO proj FROM "Project" WHERE id = NEW."projectId";
  IF NOT FOUND OR proj."deletedAt" IS NOT NULL THEN RAISE EXCEPTION 'FIN_PAYMENT_REFUND_PROJECT'; END IF;
  IF EXISTS(SELECT 1 FROM "PeriodClose" WHERE period = NEW."periodKey" AND "isClosed") THEN RAISE EXCEPTION 'CRM_PERIOD_CLOSED: payment refund % is closed', NEW."periodKey"; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_payment_refund_guard BEFORE INSERT ON "ProjectPaymentRefund" FOR EACH ROW EXECUTE FUNCTION finance_payment_refund_guard();

-- R03: two-sided receivedAmount enforcement via an append-only journal written only by triggers.
-- Each ProjectPaymentRefund allocation is recorded (ALLOCATION); each positive decrease of receivedAmount is recorded (RECEIVED_DELTA).
-- At COMMIT the deferred reconciliation guard requires sum(ALLOCATION) == sum(RECEIVED_DELTA) for the same transaction+stage.
-- Therefore: one allocation cannot finance two decreases; an allocation without a decrease and a decrease without an allocation are both rejected;
-- receivedAmount can never become negative.
ALTER TABLE "ProjectPayment" ADD CONSTRAINT "ProjectPayment_receivedAmount_nonnegative" CHECK ("receivedAmount" >= 0);

CREATE TABLE "ProjectPaymentReceivedJournal" (
  id BIGSERIAL PRIMARY KEY,
  txid BIGINT NOT NULL,
  "targetPaymentId" TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('ALLOCATION','RECEIVED_DELTA')),
  "amountKopecks" BIGINT NOT NULL CHECK ("amountKopecks" > 0),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "ProjectPaymentReceivedJournal_tx_stage_idx" ON "ProjectPaymentReceivedJournal"(txid,"targetPaymentId",kind);

CREATE FUNCTION finance_payment_received_journal_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'FIN_PAYMENT_RECEIVED_JOURNAL_IMMUTABLE'; END $$;
CREATE TRIGGER finance_payment_received_journal_immutable BEFORE UPDATE OR DELETE ON "ProjectPaymentReceivedJournal" FOR EACH ROW EXECUTE FUNCTION finance_payment_received_journal_immutable();
CREATE TRIGGER finance_payment_received_journal_no_truncate BEFORE TRUNCATE ON "ProjectPaymentReceivedJournal" FOR EACH STATEMENT EXECUTE FUNCTION finance_payment_received_journal_immutable();

CREATE OR REPLACE FUNCTION finance_project_payment_refund_journal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "ProjectPaymentReceivedJournal"(txid,"targetPaymentId",kind,"amountKopecks")
  VALUES (txid_current(), NEW."targetPaymentId", 'ALLOCATION', NEW."amountKopecks");
  RETURN NULL;
END $$;
CREATE TRIGGER finance_project_payment_refund_journal AFTER INSERT ON "ProjectPaymentRefund" FOR EACH ROW EXECUTE FUNCTION finance_project_payment_refund_journal();

-- R07A: F3 is acquired in a BEFORE UPDATE FOR EACH STATEMENT trigger, before PostgreSQL locks any ProjectPayment row.
-- A row-level BEFORE trigger fires only after the row lock is acquired, so taking F3 there would invert the order (row -> F3).
CREATE OR REPLACE FUNCTION finance_project_payment_received_prelock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(19261216,45);
  RETURN NULL;
END $$;
CREATE TRIGGER finance_project_payment_received_prelock BEFORE UPDATE ON "ProjectPayment" FOR EACH STATEMENT EXECUTE FUNCTION finance_project_payment_received_prelock();

CREATE OR REPLACE FUNCTION finance_project_payment_received_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE decr BIGINT;
BEGIN
  -- R07A: F3 already acquired by the statement-level prelock trigger.
  IF NEW."receivedAmount" IS DISTINCT FROM round(NEW."receivedAmount" * 100) / 100 THEN RAISE EXCEPTION 'FIN_PROJECT_PAYMENT_RECEIVED_PRECISION'; END IF;
  IF NEW."receivedAmount" < 0 THEN RAISE EXCEPTION 'FIN_PROJECT_PAYMENT_RECEIVED_NEGATIVE'; END IF;
  IF NEW."receivedAmount" < OLD."receivedAmount" THEN
    decr := round(OLD."receivedAmount" * 100)::bigint - round(NEW."receivedAmount" * 100)::bigint;
    -- DB20: a decrease that rounds to zero integer kopecks must never skip the journal / reconciliation.
    IF decr <= 0 THEN RAISE EXCEPTION 'FIN_PROJECT_PAYMENT_RECEIVED_PRECISION'; END IF;
    INSERT INTO "ProjectPaymentReceivedJournal"(txid,"targetPaymentId",kind,"amountKopecks")
    VALUES (txid_current(), NEW.id, 'RECEIVED_DELTA', decr);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_project_payment_received_guard BEFORE UPDATE ON "ProjectPayment" FOR EACH ROW EXECUTE FUNCTION finance_project_payment_received_guard();

CREATE OR REPLACE FUNCTION finance_project_payment_received_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE stage TEXT; alloc BIGINT; delta BIGINT; rc NUMERIC;
BEGIN
  IF TG_TABLE_NAME='ProjectPaymentRefund' THEN stage := NEW."targetPaymentId"; ELSE stage := NEW.id; END IF;
  SELECT COALESCE(sum("amountKopecks"),0)::bigint INTO alloc FROM "ProjectPaymentReceivedJournal" WHERE txid=txid_current() AND "targetPaymentId"=stage AND kind='ALLOCATION';
  SELECT COALESCE(sum("amountKopecks"),0)::bigint INTO delta FROM "ProjectPaymentReceivedJournal" WHERE txid=txid_current() AND "targetPaymentId"=stage AND kind='RECEIVED_DELTA';
  IF alloc <> delta THEN RAISE EXCEPTION 'FIN_PROJECT_PAYMENT_RECEIVED_MISMATCH'; END IF;
  SELECT "receivedAmount" INTO rc FROM "ProjectPayment" WHERE id=stage;
  IF rc IS NOT NULL AND rc < 0 THEN RAISE EXCEPTION 'FIN_PROJECT_PAYMENT_RECEIVED_NEGATIVE'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER finance_project_payment_refund_received_guard AFTER INSERT ON "ProjectPaymentRefund" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_project_payment_received_commit_guard();
CREATE CONSTRAINT TRIGGER finance_project_payment_received_commit_guard AFTER UPDATE OF "receivedAmount" ON "ProjectPayment" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_project_payment_received_commit_guard();

-- 3. Credit balance model now includes RELEASE (used = REFUND + OFFSET − RELEASE).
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
  -- Remaining may grow only as a balanced result of RELEASE: finance_credit_balance_commit_guard enforces
  -- remaining = original − (REFUND + OFFSET − RELEASE) and used ≥ 0 at COMMIT.
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION finance_credit_balance_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cid TEXT; c "FinanceCredit"%ROWTYPE; used BIGINT;
BEGIN
  IF TG_TABLE_NAME='FinanceCredit' THEN cid:=NEW.id; ELSE cid:=NEW."creditId"; END IF;
  SELECT * INTO c FROM "FinanceCredit" WHERE id=cid FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT COALESCE(sum(CASE WHEN kind='RELEASE' THEN - "amountKopecks" ELSE "amountKopecks" END),0)::bigint INTO used FROM "FinanceCreditMovement" WHERE "creditId"=cid;
  IF c."remainingKopecks" <> c."originalKopecks" - used THEN RAISE EXCEPTION 'FIN_CREDIT_BALANCE_MISMATCH'; END IF;
  IF used<0 THEN RAISE EXCEPTION 'FIN_CREDIT_BALANCE_MISMATCH'; END IF;
  RETURN NULL;
END $$;

-- 4. Credit movement guard v3: RELEASE branch, net OFFSET capacity, REFUND capacity includes same-command RELEASE.
CREATE OR REPLACE FUNCTION finance_credit_movement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c "FinanceCredit"%ROWTYPE; preview "FinanceCredit"%ROWTYPE; cash "FinanceCashDocument"%ROWTYPE; obj_project TEXT; obj_counterparty TEXT; obj_status TEXT; obj_total BIGINT; obj_paid BIGINT; obj_applied BIGINT; obj_outstanding BIGINT; obj_planned BIGINT; obj_received BIGINT; rel_total BIGINT;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(19261216,45);
  IF EXISTS(SELECT 1 FROM "PeriodClose" WHERE period=NEW."periodKey" AND "isClosed") THEN RAISE EXCEPTION 'CRM_PERIOD_CLOSED: credit movement % is closed',NEW."periodKey"; END IF;
  IF NEW."periodKey"<>to_char(NEW."businessDate",'YYYY-MM') THEN RAISE EXCEPTION 'FIN_CREDIT_PERIOD_INVALID'; END IF;
  SELECT * INTO preview FROM "FinanceCredit" WHERE id=NEW."creditId";
  IF NOT FOUND THEN RAISE EXCEPTION 'FIN_CREDIT_NOT_FOUND'; END IF;
  IF NEW.kind='RELEASE' THEN
    IF preview.kind<>'CLIENT_OVERPAYMENT' THEN RAISE EXCEPTION 'FIN_CREDIT_RELEASE_SCOPE'; END IF;
    IF NEW."targetType"<>'PAYMENT_STAGE' OR NEW."targetPaymentId" IS NULL OR NEW."cashDocumentId" IS NOT NULL OR NEW."targetInvoiceId" IS NOT NULL THEN RAISE EXCEPTION 'FIN_CREDIT_RELEASE_TARGET'; END IF;
    SELECT pp."projectId" INTO obj_project FROM "ProjectPayment" pp WHERE pp.id=NEW."targetPaymentId" FOR UPDATE;
    IF NOT FOUND OR obj_project IS DISTINCT FROM preview."projectId" THEN RAISE EXCEPTION 'FIN_CREDIT_RELEASE_SCOPE'; END IF;
    SELECT COALESCE(sum(CASE WHEN kind='OFFSET' THEN "amountKopecks" ELSE - "amountKopecks" END),0)::bigint INTO obj_applied FROM "FinanceCreditMovement" WHERE "creditId"=NEW."creditId" AND "targetPaymentId"=NEW."targetPaymentId" AND "targetType"='PAYMENT_STAGE' AND kind IN ('OFFSET','RELEASE');
    IF NEW."amountKopecks" > obj_applied THEN RAISE EXCEPTION 'FIN_CREDIT_RELEASE_EXCEEDS_APPLIED'; END IF;
  ELSIF NEW.kind='REFUND' THEN
    SELECT * INTO cash FROM "FinanceCashDocument" WHERE id=NEW."cashDocumentId" FOR UPDATE;
    IF NOT FOUND OR (cash.kind='SUPPLIER_REFUND' AND NEW."amountKopecks"<>cash."amountKopecks") OR (cash.kind='CLIENT_REFUND' AND NEW."amountKopecks">cash."amountKopecks") OR cash."projectId"<>preview."projectId" OR cash."counterpartyId" IS DISTINCT FROM preview."counterpartyId" OR (preview.kind='CLIENT_OVERPAYMENT' AND cash.kind<>'CLIENT_REFUND') OR (preview.kind='SUPPLIER_ADVANCE' AND cash.kind<>'SUPPLIER_REFUND') THEN RAISE EXCEPTION 'FIN_CREDIT_REFUND_MISMATCH'; END IF;
    IF cash."periodKey"<>NEW."periodKey" OR cash."businessDate"<>NEW."businessDate" THEN RAISE EXCEPTION 'FIN_CREDIT_PERIOD_MISMATCH'; END IF;
    IF cash."commandKey"<>NEW."commandKey" OR cash."createdBy"<>NEW."createdBy" THEN RAISE EXCEPTION 'FIN_CREDIT_REFUND_COMMAND_MISMATCH'; END IF;
  ELSE
    IF preview.kind='CLIENT_OVERPAYMENT' AND NEW."targetType"='PAYMENT_STAGE' THEN
      SELECT pp."projectId",NULL,pp."status",round(pp."plannedAmount"*100)::bigint,round(pp."receivedAmount"*100)::bigint INTO obj_project,obj_counterparty,obj_status,obj_planned,obj_received FROM "ProjectPayment" pp WHERE pp.id=NEW."targetPaymentId" FOR UPDATE;
      IF NOT FOUND OR obj_project IS DISTINCT FROM preview."projectId" THEN RAISE EXCEPTION 'FIN_CREDIT_OFFSET_SCOPE'; END IF;
      SELECT COALESCE(sum(CASE WHEN kind='RELEASE' THEN - "amountKopecks" ELSE "amountKopecks" END),0)::bigint INTO obj_applied FROM "FinanceCreditMovement" WHERE "targetPaymentId"=NEW."targetPaymentId" AND "targetType"='PAYMENT_STAGE' AND kind IN ('OFFSET','RELEASE');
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
  IF NEW.kind='OFFSET' THEN
    IF c.status='CLOSED' OR c."remainingKopecks"=0 OR NEW."amountKopecks">c."remainingKopecks" THEN RAISE EXCEPTION 'FIN_CREDIT_INSUFFICIENT'; END IF;
  ELSIF NEW.kind='REFUND' THEN
    SELECT COALESCE(sum("amountKopecks"),0)::bigint INTO rel_total FROM "FinanceCreditMovement" WHERE "commandKey"=NEW."commandKey" AND "creditId"=NEW."creditId" AND kind='RELEASE';
    IF NEW."amountKopecks" > c."remainingKopecks" + rel_total THEN RAISE EXCEPTION 'FIN_CREDIT_INSUFFICIENT'; END IF;
  END IF;
  RETURN NEW;
END $$;

-- 5. Command binding for RELEASE + orphan guard (RELEASE requires same-command REFUND and CLIENT_REFUND document).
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
    expected_actor := NEW."createdBy";
    IF NEW.kind='OFFSET' THEN allowed:=ARRAY['FINANCE_CREDIT_OFFSET']; ELSIF NEW.kind='RELEASE' THEN allowed:=ARRAY['CLIENT_REFUND']; ELSIF EXISTS(SELECT 1 FROM "FinanceCredit" WHERE id=NEW."creditId" AND kind='CLIENT_OVERPAYMENT') THEN allowed:=ARRAY['CLIENT_REFUND']; ELSE allowed:=ARRAY['SUPPLIER_REFUND']; END IF;
  END IF;
  IF cmd_status<>'POSTED' OR cmd_project IS DISTINCT FROM expected_project OR cmd_actor<>expected_actor OR NOT (cmd_type=ANY(allowed)) THEN RAISE EXCEPTION 'FIN_CREDIT_COMMAND_MISMATCH'; END IF;
  IF TG_TABLE_NAME='FinanceCreditMovement' AND NEW.kind='RELEASE' THEN
    IF NOT EXISTS(SELECT 1 FROM "FinanceCreditMovement" m WHERE m."commandKey"=NEW."commandKey" AND m.kind='REFUND' AND m."creditId"=NEW."creditId" AND m."createdBy"=NEW."createdBy" AND m."businessDate"=NEW."businessDate" AND m."periodKey"=NEW."periodKey")
       OR NOT EXISTS(SELECT 1 FROM "FinanceCashDocument" d WHERE d."commandKey"=NEW."commandKey" AND d.kind='CLIENT_REFUND') THEN
      RAISE EXCEPTION 'FINANCE_CREDIT_RELEASE_ORPHAN';
    END IF;
    IF (SELECT COALESCE(sum(m."amountKopecks"),0) FROM "FinanceCreditMovement" m WHERE m."commandKey"=NEW."commandKey" AND m."creditId"=NEW."creditId" AND m.kind='RELEASE')
       > (SELECT m."amountKopecks" FROM "FinanceCreditMovement" m WHERE m."commandKey"=NEW."commandKey" AND m."creditId"=NEW."creditId" AND m.kind='REFUND') THEN
      RAISE EXCEPTION 'FINANCE_CREDIT_RELEASE_EXCEEDS_REFUND';
    END IF;
  END IF;
  RETURN NULL;
END $$;

-- 6. Client refund binding: v1 legacy credit-only shape stays valid; v2 adds explicit credit/release/direct allocation plan.
CREATE OR REPLACE FUNCTION finance_client_refund_binding_valid(b JSONB, p_project TEXT, p_amount NUMERIC) RETURNS BOOLEAN LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE v TEXT; rel_sum NUMERIC; dir_sum NUMERIC; credit_refund NUMERIC;
BEGIN
  IF b IS NULL OR jsonb_typeof(b) <> 'object' THEN RETURN FALSE; END IF;
  IF NOT (b ? 'kind') OR jsonb_typeof(b->'kind') <> 'string' OR b->>'kind' IS DISTINCT FROM 'client_refund' THEN RETURN FALSE; END IF;
  IF NOT (b ? 'projectId') OR jsonb_typeof(b->'projectId') <> 'string' OR b->>'projectId' IS DISTINCT FROM p_project THEN RETURN FALSE; END IF;
  IF NOT (b ? 'amountKopecks') OR jsonb_typeof(b->'amountKopecks') <> 'number' THEN RETURN FALSE; END IF;
  IF (b->>'amountKopecks')::numeric IS DISTINCT FROM round(p_amount * 100) THEN RETURN FALSE; END IF;
  IF NOT (b ? 'description') OR jsonb_typeof(b->'description') <> 'string' THEN RETURN FALSE; END IF;
  IF NOT (b ? 'recipient') OR jsonb_typeof(b->'recipient') <> 'object' THEN RETURN FALSE; END IF;
  v := COALESCE(b->>'version','1');
  IF v = '1' THEN
    IF NOT (b ? 'creditId') OR jsonb_typeof(b->'creditId') <> 'string' OR length(b->>'creditId') = 0 THEN RETURN FALSE; END IF;
    IF NOT (b ? 'sourceCashDocumentId') OR jsonb_typeof(b->'sourceCashDocumentId') <> 'string' OR length(b->>'sourceCashDocumentId') = 0 THEN RETURN FALSE; END IF;
    RETURN TRUE;
  END IF;
  IF v <> '2' THEN RETURN FALSE; END IF;
  IF NOT (b ? 'creditRefundKopecks') THEN RETURN FALSE; END IF;
  IF jsonb_typeof(b->'creditRefundKopecks') <> 'number' OR (b->>'creditRefundKopecks') !~ '^[0-9]+$' THEN RETURN FALSE; END IF;
  credit_refund := (b->>'creditRefundKopecks')::numeric;
  IF credit_refund < 0 OR credit_refund > (b->>'amountKopecks')::numeric THEN RETURN FALSE; END IF;
  IF NOT (b ? 'creditId') OR jsonb_typeof(b->'creditId') NOT IN ('string','null') THEN RETURN FALSE; END IF;
  IF jsonb_typeof(b->'creditId') = 'string' AND length(b->>'creditId') = 0 THEN RETURN FALSE; END IF;
  IF NOT (b ? 'sourceCashDocumentId') OR jsonb_typeof(b->'sourceCashDocumentId') NOT IN ('string','null') THEN RETURN FALSE; END IF;
  IF jsonb_typeof(b->'sourceCashDocumentId') = 'string' AND length(b->>'sourceCashDocumentId') = 0 THEN RETURN FALSE; END IF;
  IF NOT (b ? 'releases') OR jsonb_typeof(b->'releases') <> 'array' THEN RETURN FALSE; END IF;
  IF NOT (b ? 'directRefunds') OR jsonb_typeof(b->'directRefunds') <> 'array' THEN RETURN FALSE; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(b->'releases') e WHERE jsonb_typeof(e) <> 'object' OR jsonb_typeof(e->'stageId') <> 'string' OR length(e->>'stageId') = 0 OR jsonb_typeof(e->'amountKopecks') <> 'number' OR (e->>'amountKopecks') !~ '^[0-9]+$' OR (e->>'amountKopecks')::numeric <= 0) THEN RETURN FALSE; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(b->'directRefunds') e WHERE jsonb_typeof(e) <> 'object' OR jsonb_typeof(e->'stageId') <> 'string' OR length(e->>'stageId') = 0 OR jsonb_typeof(e->'amountKopecks') <> 'number' OR (e->>'amountKopecks') !~ '^[0-9]+$' OR (e->>'amountKopecks')::numeric <= 0) THEN RETURN FALSE; END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(b->'releases')) <> (SELECT count(DISTINCT e->>'stageId') FROM jsonb_array_elements(b->'releases') e) THEN RETURN FALSE; END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(b->'directRefunds')) <> (SELECT count(DISTINCT e->>'stageId') FROM jsonb_array_elements(b->'directRefunds') e) THEN RETURN FALSE; END IF;
  SELECT COALESCE(sum((e->>'amountKopecks')::numeric),0) INTO rel_sum FROM jsonb_array_elements(b->'releases') e;
  SELECT COALESCE(sum((e->>'amountKopecks')::numeric),0) INTO dir_sum FROM jsonb_array_elements(b->'directRefunds') e;
  IF credit_refund + dir_sum <> (b->>'amountKopecks')::numeric THEN RETURN FALSE; END IF;
  IF credit_refund = 0 THEN
    IF jsonb_typeof(b->'creditId') <> 'null' OR jsonb_typeof(b->'sourceCashDocumentId') <> 'null' OR jsonb_array_length(b->'releases') <> 0 THEN RETURN FALSE; END IF;
  ELSE
    IF jsonb_typeof(b->'creditId') <> 'string' OR jsonb_typeof(b->'sourceCashDocumentId') <> 'string' THEN RETURN FALSE; END IF;
    IF rel_sum > credit_refund THEN RETURN FALSE; END IF;
  END IF;
  RETURN TRUE;
END $$;

-- Actual allocation rows must exactly match the v2 binding plan (legacy v1 handled in approval consumption guard).
CREATE OR REPLACE FUNCTION finance_client_refund_plan_matches(b JSONB, p_command TEXT, p_doc TEXT) RETURNS BOOLEAN LANGUAGE plpgsql VOLATILE AS $$
DECLARE v_credit_refund BIGINT; v_credit_id TEXT; mv "FinanceCreditMovement"%ROWTYPE; cnt INTEGER;
BEGIN
  IF b IS NULL OR b->>'version' IS DISTINCT FROM '2' THEN RETURN FALSE; END IF;
  v_credit_refund := (b->>'creditRefundKopecks')::bigint;
  v_credit_id := CASE WHEN jsonb_typeof(b->'creditId') = 'string' THEN b->>'creditId' ELSE NULL END;
  IF v_credit_refund > 0 THEN
    SELECT count(*) INTO cnt FROM "FinanceCreditMovement" WHERE "cashDocumentId"=p_doc AND "commandKey"=p_command AND kind='REFUND';
    IF cnt <> 1 THEN RETURN FALSE; END IF;
    SELECT * INTO mv FROM "FinanceCreditMovement" WHERE "cashDocumentId"=p_doc AND "commandKey"=p_command AND kind='REFUND';
    IF mv."amountKopecks" <> v_credit_refund OR mv."creditId" IS DISTINCT FROM v_credit_id THEN RETURN FALSE; END IF;
  ELSE
    IF EXISTS(SELECT 1 FROM "FinanceCreditMovement" WHERE (("cashDocumentId"=p_doc OR "commandKey"=p_command) AND kind='REFUND')) THEN RETURN FALSE; END IF;
  END IF;
  IF (SELECT count(*) FROM "FinanceCreditMovement" WHERE "commandKey"=p_command AND kind='RELEASE') <> jsonb_array_length(b->'releases') THEN RETURN FALSE; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(b->'releases') e WHERE NOT EXISTS (SELECT 1 FROM "FinanceCreditMovement" m WHERE m."commandKey"=p_command AND m.kind='RELEASE' AND m."targetType"='PAYMENT_STAGE' AND m."targetPaymentId"=e->>'stageId' AND m."amountKopecks"=(e->>'amountKopecks')::bigint AND m."creditId" IS NOT DISTINCT FROM v_credit_id)) THEN RETURN FALSE; END IF;
  IF (SELECT count(*) FROM "ProjectPaymentRefund" WHERE "cashDocumentId"=p_doc) <> jsonb_array_length(b->'directRefunds') THEN RETURN FALSE; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(b->'directRefunds') e WHERE NOT EXISTS (SELECT 1 FROM "ProjectPaymentRefund" r WHERE r."cashDocumentId"=p_doc AND r."commandKey"=p_command AND r."targetPaymentId"=e->>'stageId' AND r."amountKopecks"=(e->>'amountKopecks')::bigint)) THEN RETURN FALSE; END IF;
  IF (SELECT COALESCE(sum("amountKopecks"),0) FROM "FinanceCreditMovement" WHERE "commandKey"=p_command AND kind='REFUND')
     + (SELECT COALESCE(sum("amountKopecks"),0) FROM "ProjectPaymentRefund" WHERE "cashDocumentId"=p_doc) <> (b->>'amountKopecks')::bigint THEN RETURN FALSE; END IF;
  RETURN TRUE;
END $$;

-- 7. Deferred allocation sum guard for every CLIENT_REFUND document: amount = REFUND movements + ProjectPaymentRefund rows.
CREATE OR REPLACE FUNCTION finance_refund_document_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE doc_id TEXT; d "FinanceCashDocument"%ROWTYPE; total BIGINT; refd BIGINT; dirtotal BIGINT;
BEGIN
  IF TG_TABLE_NAME='FinanceCashDocument' THEN
    IF NEW.kind <> 'CLIENT_REFUND' THEN RETURN NULL; END IF; doc_id := NEW.id;
  ELSIF TG_TABLE_NAME='FinanceCreditMovement' THEN
    IF NEW.kind <> 'REFUND' THEN RETURN NULL; END IF; doc_id := NEW."cashDocumentId";
  ELSE
    doc_id := NEW."cashDocumentId";
  END IF;
  SELECT * INTO d FROM "FinanceCashDocument" WHERE id=doc_id;
  IF NOT FOUND OR d.kind <> 'CLIENT_REFUND' THEN RETURN NULL; END IF;
  SELECT COALESCE(sum("amountKopecks"),0)::bigint INTO refd FROM "FinanceCreditMovement" WHERE "cashDocumentId"=doc_id AND kind='REFUND';
  SELECT COALESCE(sum("amountKopecks"),0)::bigint INTO dirtotal FROM "ProjectPaymentRefund" WHERE "cashDocumentId"=doc_id;
  total := refd + dirtotal;
  IF total <> d."amountKopecks" THEN RAISE EXCEPTION 'FIN_CLIENT_REFUND_ALLOCATION_MISMATCH'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER finance_refund_document_cash_guard AFTER INSERT ON "FinanceCashDocument" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_refund_document_commit_guard();
CREATE CONSTRAINT TRIGGER finance_refund_document_movement_guard AFTER INSERT ON "FinanceCreditMovement" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_refund_document_commit_guard();
CREATE CONSTRAINT TRIGGER finance_refund_document_direct_guard AFTER INSERT ON "ProjectPaymentRefund" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_refund_document_commit_guard();

-- 8. Approval binding guard: legacy v1 credit-only and new v2 allocation-plan approvals.
CREATE OR REPLACE FUNCTION approval_request_financial_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE is_director BOOLEAN; cp "Counterparty"%ROWTYPE; fc "FinanceCredit"%ROWTYPE; rel_sum BIGINT;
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
      IF NEW.type = 'supplier_advance' THEN
        IF NEW."counterpartyId" IS NULL THEN RAISE EXCEPTION 'APPROVAL_BINDING_REQUIRED'; END IF;
        IF NOT finance_supplier_binding_valid(NEW.binding, NEW."projectId", NEW."counterpartyId", NEW.amount) THEN RAISE EXCEPTION 'APPROVAL_BINDING_INVALID'; END IF;
        SELECT * INTO cp FROM "Counterparty" WHERE id = NEW."counterpartyId";
        IF NOT FOUND OR cp."deletedAt" IS NOT NULL THEN RAISE EXCEPTION 'APPROVAL_BINDING_INVALID'; END IF;
        IF (NEW.binding->'supplier'->>'name') IS DISTINCT FROM cp.name
           OR (NEW.binding->'supplier'->>'inn') IS DISTINCT FROM cp.inn
           OR (NEW.binding->'supplier'->>'kpp') IS DISTINCT FROM cp.kpp
           OR (NEW.binding->'supplier'->>'bankName') IS DISTINCT FROM cp."bankName"
           OR (NEW.binding->'supplier'->>'bankAccount') IS DISTINCT FROM cp."bankAccount"
           OR (NEW.binding->'supplier'->>'korAccount') IS DISTINCT FROM cp."korAccount"
           OR (NEW.binding->'supplier'->>'bik') IS DISTINCT FROM cp.bik
           OR (NEW.binding->>'paymentRevision')::int IS DISTINCT FROM cp."paymentRevision" THEN
          RAISE EXCEPTION 'APPROVAL_BINDING_INVALID';
        END IF;
      ELSIF NEW.type = 'client_refund' THEN
        IF NEW."counterpartyId" IS NOT NULL THEN RAISE EXCEPTION 'APPROVAL_BINDING_REQUIRED'; END IF;
        IF NOT finance_client_refund_binding_valid(NEW.binding, NEW."projectId", NEW.amount)
           OR NOT finance_client_refund_recipient_valid(NEW."projectId", NEW.binding->'recipient') THEN
          RAISE EXCEPTION 'APPROVAL_BINDING_INVALID';
        END IF;
        IF COALESCE(NEW.binding->>'version','1') = '1' THEN
          SELECT * INTO fc FROM "FinanceCredit" WHERE id = NEW.binding->>'creditId';
          IF NOT FOUND OR fc.kind <> 'CLIENT_OVERPAYMENT' OR fc."projectId" <> NEW."projectId"
             OR fc."counterpartyId" IS NOT NULL OR fc."sourceCashDocumentId" <> (NEW.binding->>'sourceCashDocumentId')
             OR fc.status = 'CLOSED' OR fc."remainingKopecks" < (NEW.binding->>'amountKopecks')::bigint THEN
            RAISE EXCEPTION 'APPROVAL_BINDING_INVALID';
          END IF;
        ELSE
          IF jsonb_array_length(NEW.binding->'directRefunds') > 0 THEN
            IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.binding->'directRefunds') e LEFT JOIN "ProjectPayment" pp ON pp.id=e->>'stageId' WHERE pp.id IS NULL OR pp."projectId"<>NEW."projectId" OR (e->>'amountKopecks')::bigint > round(pp."receivedAmount"*100)::bigint) THEN RAISE EXCEPTION 'APPROVAL_BINDING_INVALID'; END IF;
          END IF;
          IF (NEW.binding->>'creditRefundKopecks')::bigint > 0 THEN
            SELECT * INTO fc FROM "FinanceCredit" WHERE id = NEW.binding->>'creditId';
            IF NOT FOUND OR fc.kind <> 'CLIENT_OVERPAYMENT' OR fc."projectId" <> NEW."projectId" OR fc."counterpartyId" IS NOT NULL OR fc."sourceCashDocumentId" <> (NEW.binding->>'sourceCashDocumentId') THEN RAISE EXCEPTION 'APPROVAL_BINDING_INVALID'; END IF;
            SELECT COALESCE(sum((e->>'amountKopecks')::bigint),0) INTO rel_sum FROM jsonb_array_elements(NEW.binding->'releases') e;
            IF rel_sum <> GREATEST((NEW.binding->>'creditRefundKopecks')::bigint - fc."remainingKopecks", 0) THEN RAISE EXCEPTION 'APPROVAL_BINDING_INVALID'; END IF;
            IF jsonb_array_length(NEW.binding->'releases') > 0 THEN
              IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.binding->'releases') e LEFT JOIN "ProjectPayment" pp ON pp.id=e->>'stageId' WHERE pp.id IS NULL OR pp."projectId"<>NEW."projectId" OR (e->>'amountKopecks')::bigint > (SELECT COALESCE(sum(CASE WHEN m.kind='RELEASE' THEN -m."amountKopecks" ELSE m."amountKopecks" END),0) FROM "FinanceCreditMovement" m WHERE m."creditId"=fc.id AND m."targetPaymentId"=pp.id AND m."targetType"='PAYMENT_STAGE' AND m.kind IN ('OFFSET','RELEASE'))) THEN RAISE EXCEPTION 'APPROVAL_BINDING_INVALID'; END IF;
            END IF;
          END IF;
        END IF;
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.type IN ('supplier_advance','client_refund') THEN RAISE EXCEPTION 'APPROVAL_DELETE_FORBIDDEN'; END IF;
    RETURN OLD;
  END IF;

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

  IF OLD.status IN ('rejected','revoked','consumed') THEN RAISE EXCEPTION 'APPROVAL_TERMINAL_IMMUTABLE'; END IF;

  IF OLD."decidedBy" IS NOT NULL AND NEW."decidedBy" IS DISTINCT FROM OLD."decidedBy" THEN RAISE EXCEPTION 'APPROVAL_DECIDER_IMMUTABLE'; END IF;
  IF OLD."decidedAt" IS NOT NULL AND NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt" THEN RAISE EXCEPTION 'APPROVAL_DECIDER_IMMUTABLE'; END IF;

  IF NEW.status = 'pending' THEN
    IF NEW."decidedBy" IS NOT NULL OR NEW."decidedAt" IS NOT NULL OR NEW."consumedAt" IS NOT NULL OR NEW."consumedBy" IS NOT NULL OR NEW."consumedCommandKey" IS NOT NULL THEN
      RAISE EXCEPTION 'APPROVAL_STATUS_FIELDS';
    END IF;
  ELSIF NEW.status IN ('approved','rejected') THEN
    IF NEW."decidedBy" IS NULL OR NEW."decidedAt" IS NULL THEN RAISE EXCEPTION 'APPROVAL_DECIDER_REQUIRED'; END IF;
    IF NEW."consumedAt" IS NOT NULL OR NEW."consumedBy" IS NOT NULL OR NEW."consumedCommandKey" IS NOT NULL THEN RAISE EXCEPTION 'APPROVAL_CONSUMPTION_INVALID'; END IF;
    IF NEW."decidedBy" = NEW."requestedBy" THEN RAISE EXCEPTION 'APPROVAL_SELF_DECISION'; END IF;
    SELECT EXISTS (
      SELECT 1 FROM "User" u JOIN "UserRole" ur ON ur."userId" = u.id JOIN "Role" r ON r.id = ur."roleId"
      WHERE u.id = NEW."decidedBy" AND u."isActive" AND u."deletedAt" IS NULL AND r.code = 'director'
    ) INTO is_director;
    IF NOT is_director THEN RAISE EXCEPTION 'APPROVAL_DECIDER_INVALID'; END IF;
  ELSIF NEW.status = 'revoked' THEN
    IF NEW."consumedAt" IS NOT NULL OR NEW."consumedBy" IS NOT NULL OR NEW."consumedCommandKey" IS NOT NULL THEN RAISE EXCEPTION 'APPROVAL_CONSUMPTION_INVALID'; END IF;
    IF (NEW."decidedBy" IS NULL) <> (NEW."decidedAt" IS NULL) THEN RAISE EXCEPTION 'APPROVAL_STATUS_FIELDS'; END IF;
  ELSIF NEW.status = 'consumed' THEN
    IF NEW."decidedBy" IS NULL OR NEW."decidedAt" IS NULL THEN RAISE EXCEPTION 'APPROVAL_DECIDER_REQUIRED'; END IF;
    IF NEW."consumedAt" IS NULL OR NEW."consumedBy" IS NULL OR NEW."consumedCommandKey" IS NULL THEN RAISE EXCEPTION 'APPROVAL_CONSUMPTION_INVALID'; END IF;
    IF NEW."consumedBy" = NEW."decidedBy" THEN RAISE EXCEPTION 'APPROVAL_SEPARATION'; END IF;
    IF NEW."decidedBy" = NEW."requestedBy" THEN RAISE EXCEPTION 'APPROVAL_SELF_DECISION'; END IF;
    SELECT EXISTS (
      SELECT 1 FROM "User" u JOIN "UserRole" ur ON ur."userId" = u.id JOIN "Role" r ON r.id = ur."roleId"
      WHERE u.id = NEW."decidedBy" AND u."isActive" AND u."deletedAt" IS NULL AND r.code = 'director'
    ) INTO is_director;
    IF NOT is_director THEN RAISE EXCEPTION 'APPROVAL_DECIDER_INVALID'; END IF;
  END IF;

  RETURN NEW;
END $$;

-- 9. Deferred approval consumption guard: v1 keeps previous R01..R04 checks; v2 additionally requires exact allocation plan rows.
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
    IF COALESCE(NEW.binding->>'version','1') = '1' THEN
      SELECT * INTO mv FROM "FinanceCreditMovement" WHERE "cashDocumentId" = doc.id;
      IF NOT FOUND OR mv.kind IS DISTINCT FROM 'REFUND' OR mv."amountKopecks" IS DISTINCT FROM doc."amountKopecks"
         OR mv."commandKey" IS DISTINCT FROM cmd."idempotencyKey" OR mv."creditId" IS DISTINCT FROM (NEW.binding->>'creditId') THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
      SELECT * INTO fc FROM "FinanceCredit" WHERE id = NEW.binding->>'creditId';
      IF NOT FOUND OR fc.kind IS DISTINCT FROM 'CLIENT_OVERPAYMENT' OR fc."projectId" IS DISTINCT FROM NEW."projectId"
         OR fc."counterpartyId" IS NOT NULL OR fc."sourceCashDocumentId" IS DISTINCT FROM (NEW.binding->>'sourceCashDocumentId') THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
      IF EXISTS(SELECT 1 FROM "FinanceCreditMovement" WHERE "commandKey"=cmd."idempotencyKey" AND kind='RELEASE')
         OR EXISTS(SELECT 1 FROM "ProjectPaymentRefund" WHERE "cashDocumentId"=doc.id) THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
      IF cmd."resultKind" IS DISTINCT FROM 'CLIENT_REFUND'
         OR cmd."resultId" IS DISTINCT FROM mv.id
         OR cmd."resultJson"->>'transactionId' IS DISTINCT FROM tx_row.id
         OR cmd."resultJson"->>'cashDocumentId' IS DISTINCT FROM doc.id
         OR cmd."resultJson"->>'movementId' IS DISTINCT FROM mv.id
         OR cmd."resultJson"->>'creditId' IS DISTINCT FROM (NEW.binding->>'creditId')
         OR cmd."resultJson"->>'amountKopecks' IS DISTINCT FROM (NEW.binding->>'amountKopecks')
         OR cmd."resultJson"->>'creditRemainingKopecks' IS DISTINCT FROM fc."remainingKopecks"::text THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
    ELSE
      IF NOT finance_client_refund_plan_matches(NEW.binding, cmd."idempotencyKey", doc.id) THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
      IF NOT finance_client_refund_result_matches(NEW.binding, cmd."idempotencyKey", doc.id, tx_row.id) THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
      IF cmd."resultKind" IS DISTINCT FROM 'CLIENT_REFUND'
         OR cmd."resultId" IS DISTINCT FROM tx_row.id
         OR cmd."resultJson"->>'transactionId' IS DISTINCT FROM tx_row.id
         OR cmd."resultJson"->>'cashDocumentId' IS DISTINCT FROM doc.id
         OR cmd."resultJson"->>'amountKopecks' IS DISTINCT FROM (NEW.binding->>'amountKopecks') THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
      IF (NEW.binding->>'creditRefundKopecks')::bigint > 0 THEN
        SELECT * INTO fc FROM "FinanceCredit" WHERE id = NEW.binding->>'creditId';
        IF NOT FOUND OR fc.kind IS DISTINCT FROM 'CLIENT_OVERPAYMENT' OR fc."projectId" IS DISTINCT FROM NEW."projectId"
           OR fc."counterpartyId" IS NOT NULL OR fc."sourceCashDocumentId" IS DISTINCT FROM (NEW.binding->>'sourceCashDocumentId') THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
        IF cmd."resultJson"->>'creditRemainingKopecks' IS DISTINCT FROM fc."remainingKopecks"::text THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END $$;

-- R01: reverse guard replacement from migration250000 version.
-- CLIENT_REFUND may have 0 REFUND movements (direct-only) or 1 (credit/mixed); total allocation is enforced by finance_refund_document_commit_guard.
-- SUPPLIER_REFUND still requires exactly one REFUND movement of a SUPPLIER_ADVANCE credit.
CREATE OR REPLACE FUNCTION finance_cash_document_reverse_c56_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cnt INTEGER; c "FinanceCredit"%ROWTYPE;
BEGIN
  IF NEW.kind = 'CLIENT_REFUND' THEN
    SELECT count(*) INTO cnt FROM "FinanceCreditMovement" m JOIN "FinanceCredit" fc ON fc.id=m."creditId" WHERE m."cashDocumentId"=NEW.id AND m.kind='REFUND' AND fc.kind='CLIENT_OVERPAYMENT';
    IF cnt > 1 THEN RAISE EXCEPTION 'FIN_REFUND_MOVEMENT_DUPLICATE'; END IF;
  ELSIF NEW.kind = 'SUPPLIER_REFUND' THEN
    SELECT count(*) INTO cnt FROM "FinanceCreditMovement" m JOIN "FinanceCredit" fc ON fc.id=m."creditId" WHERE m."cashDocumentId"=NEW.id AND m.kind='REFUND' AND fc.kind='SUPPLIER_ADVANCE';
    IF cnt <> 1 THEN RAISE EXCEPTION 'FIN_REFUND_MOVEMENT_REQUIRED'; END IF;
  ELSIF NEW.kind = 'SUPPLIER_ADVANCE' THEN
    SELECT * INTO c FROM "FinanceCredit" WHERE "sourceCashDocumentId"=NEW.id AND kind='SUPPLIER_ADVANCE';
    IF NOT FOUND OR c."originalKopecks"<>NEW."amountKopecks" THEN RAISE EXCEPTION 'FIN_SUPPLIER_ADVANCE_CREDIT_REQUIRED'; END IF;
  END IF;
  RETURN NULL;
END $$;
-- R06: v2 resultJson must reference exactly the actual movement/allocation rows (no substituted/missing/extra/duplicate ids).
CREATE OR REPLACE FUNCTION finance_client_refund_result_matches(b JSONB, p_command TEXT, p_doc TEXT, p_tx TEXT) RETURNS BOOLEAN LANGUAGE plpgsql VOLATILE AS $$
DECLARE cmd "FinancialCommand"%ROWTYPE; v_credit_refund BIGINT; v_credit_id TEXT; v_mv_id TEXT;
BEGIN
  IF b IS NULL OR b->>'version' IS DISTINCT FROM '2' THEN RETURN FALSE; END IF;
  SELECT * INTO cmd FROM "FinancialCommand" WHERE "idempotencyKey" = p_command;
  IF NOT FOUND OR cmd."resultJson" IS NULL OR jsonb_typeof(cmd."resultJson") <> 'object' THEN RETURN FALSE; END IF;
  v_credit_refund := (b->>'creditRefundKopecks')::bigint;
  v_credit_id := CASE WHEN jsonb_typeof(b->'creditId') = 'string' THEN b->>'creditId' ELSE NULL END;
  IF cmd."resultKind" IS DISTINCT FROM 'CLIENT_REFUND' OR cmd."resultId" IS DISTINCT FROM p_tx THEN RETURN FALSE; END IF;
  IF cmd."resultJson"->>'transactionId' IS DISTINCT FROM p_tx OR cmd."resultJson"->>'cashDocumentId' IS DISTINCT FROM p_doc
     OR cmd."resultJson"->>'amountKopecks' IS DISTINCT FROM (b->>'amountKopecks') THEN RETURN FALSE; END IF;
  IF NOT (cmd."resultJson" ? 'creditId') OR (cmd."resultJson"->>'creditId') IS DISTINCT FROM v_credit_id THEN RETURN FALSE; END IF;
  IF NOT (cmd."resultJson" ? 'refundMovementId') THEN RETURN FALSE; END IF;
  IF v_credit_refund > 0 THEN
    SELECT id INTO v_mv_id FROM "FinanceCreditMovement" WHERE "cashDocumentId"=p_doc AND "commandKey"=p_command AND kind='REFUND';
    IF v_mv_id IS NULL OR cmd."resultJson"->>'refundMovementId' IS DISTINCT FROM v_mv_id THEN RETURN FALSE; END IF;
    IF cmd."resultJson"->>'creditRemainingKopecks' IS DISTINCT FROM (SELECT "remainingKopecks"::text FROM "FinanceCredit" WHERE id=v_credit_id) THEN RETURN FALSE; END IF;
  ELSE
    IF jsonb_typeof(cmd."resultJson"->'refundMovementId') <> 'null' THEN RETURN FALSE; END IF;
  END IF;
  IF NOT (cmd."resultJson" ? 'releaseMovementIds') OR jsonb_typeof(cmd."resultJson"->'releaseMovementIds') <> 'array' THEN RETURN FALSE; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(cmd."resultJson"->'releaseMovementIds') e WHERE jsonb_typeof(e) <> 'string') THEN RETURN FALSE; END IF;
  IF (SELECT COALESCE(array_agg(value ORDER BY value), ARRAY[]::text[]) FROM jsonb_array_elements_text(cmd."resultJson"->'releaseMovementIds'))
     IS DISTINCT FROM (SELECT COALESCE(array_agg(id ORDER BY id), ARRAY[]::text[]) FROM "FinanceCreditMovement" WHERE "commandKey"=p_command AND kind='RELEASE') THEN RETURN FALSE; END IF;
  IF NOT (cmd."resultJson" ? 'directRefundIds') OR jsonb_typeof(cmd."resultJson"->'directRefundIds') <> 'array' THEN RETURN FALSE; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(cmd."resultJson"->'directRefundIds') e WHERE jsonb_typeof(e) <> 'string') THEN RETURN FALSE; END IF;
  IF (SELECT COALESCE(array_agg(value ORDER BY value), ARRAY[]::text[]) FROM jsonb_array_elements_text(cmd."resultJson"->'directRefundIds'))
     IS DISTINCT FROM (SELECT COALESCE(array_agg(id ORDER BY id), ARRAY[]::text[]) FROM "ProjectPaymentRefund" WHERE "cashDocumentId"=p_doc AND "commandKey"=p_command) THEN RETURN FALSE; END IF;
  RETURN TRUE;
END $$;
-- R03A: protected journal owner (same pattern as FIN-B.4 / SEC-102-02A): NOLOGIN owner; runtime role has no privileges
-- on the journal/sequence and is not a member of the owner; journal is written only by SECURITY DEFINER trigger functions
-- with fixed search_path. Application DATABASE_URL is not switched here (SEC-102-02B remains open).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_payment_received_guard') THEN
    CREATE ROLE crm_payment_received_guard NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO crm_payment_received_guard;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO crm_payment_received_guard;
ALTER TABLE "ProjectPaymentReceivedJournal" OWNER TO crm_payment_received_guard;
ALTER SEQUENCE "ProjectPaymentReceivedJournal_id_seq" OWNER TO crm_payment_received_guard;
ALTER FUNCTION finance_payment_received_journal_immutable() OWNER TO crm_payment_received_guard;
ALTER FUNCTION finance_project_payment_refund_journal() OWNER TO crm_payment_received_guard;
ALTER FUNCTION finance_project_payment_received_guard() OWNER TO crm_payment_received_guard;
ALTER FUNCTION finance_project_payment_received_commit_guard() OWNER TO crm_payment_received_guard;
ALTER FUNCTION finance_project_payment_received_prelock() OWNER TO crm_payment_received_guard;
ALTER FUNCTION finance_payment_received_journal_immutable() SECURITY DEFINER;
ALTER FUNCTION finance_project_payment_refund_journal() SECURITY DEFINER;
ALTER FUNCTION finance_project_payment_received_guard() SECURITY DEFINER;
ALTER FUNCTION finance_project_payment_received_commit_guard() SECURITY DEFINER;
ALTER FUNCTION finance_project_payment_received_prelock() SECURITY DEFINER;
ALTER FUNCTION finance_payment_received_journal_immutable() SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION finance_project_payment_refund_journal() SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION finance_project_payment_received_guard() SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION finance_project_payment_received_commit_guard() SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION finance_project_payment_received_prelock() SET search_path = pg_catalog, public, pg_temp;
REVOKE ALL ON TABLE "ProjectPaymentReceivedJournal" FROM PUBLIC;
REVOKE ALL ON TABLE "ProjectPaymentReceivedJournal" FROM crm_finance_runtime;
REVOKE ALL ON TABLE "ProjectPaymentReceivedJournal" FROM crm_payment_received_guard;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "ProjectPaymentReceivedJournal" TO crm_payment_received_guard;
REVOKE ALL ON SEQUENCE "ProjectPaymentReceivedJournal_id_seq" FROM PUBLIC;
REVOKE ALL ON SEQUENCE "ProjectPaymentReceivedJournal_id_seq" FROM crm_finance_runtime;
GRANT USAGE, SELECT, UPDATE ON SEQUENCE "ProjectPaymentReceivedJournal_id_seq" TO crm_payment_received_guard;
-- Runtime application role must not inherit the protected owner role.
REVOKE crm_payment_received_guard FROM crm_finance_runtime;