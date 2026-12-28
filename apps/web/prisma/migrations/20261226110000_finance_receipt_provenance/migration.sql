-- SEC01-D foundation: new provenance is private until the trusted receipt RPC
-- and the atomic historical boundary are installed. Existing receipts are unchanged.
BEGIN;
CREATE TABLE crm_finance_guard.receipt_application (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id text NOT NULL UNIQUE REFERENCES public."Transaction"(id) ON DELETE RESTRICT,
  cash_document_id text NOT NULL UNIQUE REFERENCES public."FinanceCashDocument"(id) ON DELETE RESTRICT,
  project_id text NOT NULL REFERENCES public."Project"(id) ON DELETE RESTRICT,
  command_key text NOT NULL UNIQUE REFERENCES public."FinancialCommand"("idempotencyKey") ON DELETE RESTRICT,
  grant_jti uuid NOT NULL UNIQUE REFERENCES crm_finance_guard.operation_grant(jti) ON DELETE RESTRICT,
  actor_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  amount_kopecks bigint NOT NULL CHECK (amount_kopecks > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_txid bigint NOT NULL DEFAULT txid_current()
);
CREATE TABLE crm_finance_guard.receipt_stage_allocation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES crm_finance_guard.receipt_application(id) ON DELETE RESTRICT,
  stage_id text NOT NULL REFERENCES public."ProjectPayment"(id) ON DELETE RESTRICT,
  amount_kopecks bigint NOT NULL CHECK (amount_kopecks > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (application_id, stage_id)
);
CREATE INDEX receipt_application_txid_idx ON crm_finance_guard.receipt_application(created_txid);
CREATE INDEX receipt_stage_allocation_stage_idx ON crm_finance_guard.receipt_stage_allocation(stage_id);
CREATE TABLE crm_finance_guard.receipt_stage_delta (
  allocation_id uuid PRIMARY KEY REFERENCES crm_finance_guard.receipt_stage_allocation(id) ON DELETE RESTRICT,
  txid bigint NOT NULL,
  amount_kopecks bigint NOT NULL CHECK (amount_kopecks > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE crm_finance_guard.receipt_application OWNER TO crm_payment_receipt_guard;
ALTER TABLE crm_finance_guard.receipt_stage_allocation OWNER TO crm_payment_receipt_guard;
ALTER TABLE crm_finance_guard.receipt_stage_delta OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON crm_finance_guard.receipt_application, crm_finance_guard.receipt_stage_allocation, crm_finance_guard.receipt_stage_delta
  FROM PUBLIC, crm_finance_runtime, crm_finance_auth_broker;
GRANT SELECT ON public."Transaction", public."FinanceCashDocument", public."FinancialCommand", public."ProjectPayment", public."FinanceCredit"
  TO crm_payment_receipt_guard;
GRANT UPDATE (id) ON public."Transaction", public."FinanceCashDocument", public."ProjectPayment" TO crm_payment_receipt_guard;
GRANT UPDATE ("idempotencyKey") ON public."FinancialCommand" TO crm_payment_receipt_guard;

CREATE FUNCTION crm_finance_guard.validate_receipt_application()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  receipt public."Transaction"%ROWTYPE;
  document public."FinanceCashDocument"%ROWTYPE;
  command public."FinancialCommand"%ROWTYPE;
  grant_row crm_finance_guard.operation_grant%ROWTYPE;
  business_date date;
  details jsonb;
BEGIN
  SELECT * INTO grant_row FROM crm_finance_guard.operation_grant WHERE jti = NEW.grant_jti FOR UPDATE;
  IF NOT FOUND OR grant_row.authorized_txid IS DISTINCT FROM txid_current()
    OR grant_row.subject IS DISTINCT FROM NEW.actor_id OR grant_row.consumed_at IS NOT NULL
    OR grant_row.expires_at <= clock_timestamp() OR NEW.created_txid <> txid_current() THEN
    RAISE EXCEPTION 'RECEIPT_AUTHORITY_DENIED';
  END IF;
  IF coalesce(grant_row.authorized_operation->>'endpoint', '') NOT IN ('project-payment.record', 'bank.confirm-receipt')
    OR grant_row.authorized_operation->>'projectId' IS DISTINCT FROM NEW.project_id
    OR grant_row.authorized_operation->>'commandKey' IS DISTINCT FROM NEW.command_key
    OR grant_row.authorized_operation->'details'->>'amountKopecks' IS DISTINCT FROM NEW.amount_kopecks::text THEN
    RAISE EXCEPTION 'RECEIPT_OPERATION_MISMATCH';
  END IF;
  SELECT * INTO command FROM public."FinancialCommand" WHERE "idempotencyKey" = NEW.command_key FOR SHARE;
  IF NOT FOUND OR command."actorId" IS DISTINCT FROM NEW.actor_id
    OR command."projectId" IS DISTINCT FROM NEW.project_id OR command."scopeId" IS DISTINCT FROM NEW.project_id
    OR command."scopeKind" <> 'PROJECT' OR command."commandType" <> 'CLIENT_RECEIPT' THEN
    RAISE EXCEPTION 'RECEIPT_COMMAND_MISMATCH';
  END IF;
  SELECT * INTO receipt FROM public."Transaction" WHERE id = NEW.transaction_id FOR SHARE;
  IF NOT FOUND OR receipt."projectId" IS DISTINCT FROM NEW.project_id OR receipt."createdBy" <> NEW.actor_id
    OR receipt.type <> 'income' OR receipt.status <> 'confirmed' OR receipt."deletedAt" IS NOT NULL
    OR receipt.source <> 'client_receipt' OR receipt."externalId" IS DISTINCT FROM NEW.command_key
    OR receipt.amount * 100 <> NEW.amount_kopecks THEN
    RAISE EXCEPTION 'RECEIPT_TRANSACTION_MISMATCH';
  END IF;
  details := grant_row.authorized_operation->'details';
  IF grant_row.authorized_operation->>'endpoint' = 'project-payment.record' THEN
    IF receipt."paymentMethod" IS DISTINCT FROM details->>'paymentMethod'
      OR (details->>'description' IS NOT NULL AND receipt.description IS DISTINCT FROM details->>'description') THEN
      RAISE EXCEPTION 'RECEIPT_OPERATION_MISMATCH';
    END IF;
  ELSIF receipt."paymentMethod" IS DISTINCT FROM 'bank' THEN
    RAISE EXCEPTION 'RECEIPT_OPERATION_MISMATCH';
  END IF;
  IF details->>'transactionDate' IS NOT NULL THEN
    BEGIN
      IF receipt.date IS DISTINCT FROM ((details->>'transactionDate')::timestamptz AT TIME ZONE 'UTC') THEN
        RAISE EXCEPTION 'RECEIPT_OPERATION_MISMATCH';
      END IF;
    EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'RECEIPT_OPERATION_MISMATCH';
    END;
  END IF;
  -- Prisma timestamps are UTC; business-date policy uses fixed UTC+10.
  business_date := (receipt.date + interval '10 hours')::date;
  SELECT * INTO document FROM public."FinanceCashDocument" WHERE id = NEW.cash_document_id FOR SHARE;
  IF NOT FOUND OR document."transactionId" <> NEW.transaction_id OR document."projectId" <> NEW.project_id
    OR document.kind <> 'CLIENT_RECEIPT' OR document.currency <> 'RUB'
    OR document."amountKopecks" <> NEW.amount_kopecks OR document."createdBy" <> NEW.actor_id
    OR document."commandKey" <> NEW.command_key OR document."businessDate" <> business_date
    OR document."periodKey" <> to_char(business_date, 'YYYY-MM') THEN
    RAISE EXCEPTION 'RECEIPT_DOCUMENT_MISMATCH';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION crm_finance_guard.validate_receipt_allocation()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  application crm_finance_guard.receipt_application%ROWTYPE;
  allocated numeric;
  stage_project text;
BEGIN
  SELECT * INTO application FROM crm_finance_guard.receipt_application WHERE id = NEW.application_id FOR UPDATE;
  IF NOT FOUND OR application.created_txid <> txid_current() THEN
    RAISE EXCEPTION 'RECEIPT_APPLICATION_CLOSED';
  END IF;
  SELECT "projectId" INTO stage_project FROM public."ProjectPayment" WHERE id = NEW.stage_id FOR SHARE;
  IF NOT FOUND OR stage_project <> application.project_id THEN
    RAISE EXCEPTION 'RECEIPT_STAGE_MISMATCH';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM crm_finance_guard.operation_grant
    WHERE jti = application.grant_jti AND authorized_txid = txid_current()
      AND authorized_operation->'details'->>'stageId' = NEW.stage_id AND consumed_at IS NULL) THEN
    RAISE EXCEPTION 'RECEIPT_OPERATION_MISMATCH';
  END IF;
  SELECT COALESCE(sum(amount_kopecks), 0) INTO allocated FROM crm_finance_guard.receipt_stage_allocation
    WHERE application_id = application.id;
  IF allocated + NEW.amount_kopecks > application.amount_kopecks THEN
    RAISE EXCEPTION 'RECEIPT_OVERALLOCATED';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION crm_finance_guard.reject_provenance_mutation()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'RECEIPT_PROVENANCE_IMMUTABLE';
END $$;

-- Only tracks receipt applications created by the prototype in this transaction.
-- The final cutover will reject all unexplained increases and cover refunds.
CREATE FUNCTION crm_finance_guard.record_receipt_delta()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE expected numeric; actual numeric;
BEGIN
  IF NEW."receivedAmount" <= OLD."receivedAmount" OR NOT EXISTS (
    SELECT 1 FROM crm_finance_guard.receipt_application WHERE created_txid = txid_current()
  ) THEN RETURN NEW; END IF;
  actual := (NEW."receivedAmount" - OLD."receivedAmount") * 100;
  SELECT coalesce(sum(a.amount_kopecks), 0) INTO expected
    FROM crm_finance_guard.receipt_stage_allocation a
    JOIN crm_finance_guard.receipt_application r ON r.id = a.application_id
    LEFT JOIN crm_finance_guard.receipt_stage_delta d ON d.allocation_id = a.id
    WHERE r.created_txid = txid_current() AND a.stage_id = NEW.id AND d.allocation_id IS NULL;
  IF expected <> actual THEN RAISE EXCEPTION 'RECEIPT_STAGE_DELTA_MISMATCH'; END IF;
  INSERT INTO crm_finance_guard.receipt_stage_delta (allocation_id, txid, amount_kopecks)
    SELECT a.id, txid_current(), a.amount_kopecks
    FROM crm_finance_guard.receipt_stage_allocation a
    JOIN crm_finance_guard.receipt_application r ON r.id = a.application_id
    LEFT JOIN crm_finance_guard.receipt_stage_delta d ON d.allocation_id = a.id
    WHERE r.created_txid = txid_current() AND a.stage_id = NEW.id AND d.allocation_id IS NULL;
  RETURN NEW;
END $$;

CREATE FUNCTION crm_finance_guard.check_receipt_commit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE allocated numeric; credit numeric;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM crm_finance_guard.operation_grant WHERE jti = NEW.grant_jti
    AND consumed_txid = txid_current()) OR NOT EXISTS (
    SELECT 1 FROM public."FinancialCommand" WHERE "idempotencyKey" = NEW.command_key
      AND status = 'POSTED' AND "resultKind" = 'CLIENT_RECEIPT' AND "resultId" = NEW.transaction_id
      AND "resultJson"->>'transactionId' = NEW.transaction_id
      AND "resultJson"->>'cashDocumentId' = NEW.cash_document_id
  ) THEN RAISE EXCEPTION 'RECEIPT_COMMIT_INCOMPLETE'; END IF;
  IF EXISTS (SELECT 1 FROM crm_finance_guard.receipt_stage_allocation a
    LEFT JOIN crm_finance_guard.receipt_stage_delta d ON d.allocation_id = a.id
    WHERE a.application_id = NEW.id AND (d.allocation_id IS NULL
      OR d.amount_kopecks <> a.amount_kopecks OR d.txid <> txid_current())) THEN
    RAISE EXCEPTION 'RECEIPT_STAGE_DELTA_MISMATCH';
  END IF;
  SELECT coalesce(sum(amount_kopecks), 0) INTO allocated FROM crm_finance_guard.receipt_stage_allocation
    WHERE application_id = NEW.id;
  SELECT coalesce(sum("originalKopecks"), 0) INTO credit FROM public."FinanceCredit"
    WHERE "sourceCashDocumentId" = NEW.cash_document_id AND kind = 'CLIENT_OVERPAYMENT';
  IF allocated + credit <> NEW.amount_kopecks THEN RAISE EXCEPTION 'RECEIPT_AMOUNT_UNBALANCED'; END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER validate_receipt_application BEFORE INSERT ON crm_finance_guard.receipt_application
  FOR EACH ROW EXECUTE FUNCTION crm_finance_guard.validate_receipt_application();
CREATE TRIGGER validate_receipt_allocation BEFORE INSERT ON crm_finance_guard.receipt_stage_allocation
  FOR EACH ROW EXECUTE FUNCTION crm_finance_guard.validate_receipt_allocation();
CREATE TRIGGER receipt_application_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON crm_finance_guard.receipt_application
  FOR EACH STATEMENT EXECUTE FUNCTION crm_finance_guard.reject_provenance_mutation();
CREATE TRIGGER receipt_allocation_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON crm_finance_guard.receipt_stage_allocation
  FOR EACH STATEMENT EXECUTE FUNCTION crm_finance_guard.reject_provenance_mutation();
CREATE TRIGGER receipt_delta_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON crm_finance_guard.receipt_stage_delta
  FOR EACH STATEMENT EXECUTE FUNCTION crm_finance_guard.reject_provenance_mutation();
CREATE TRIGGER receipt_stage_delta AFTER UPDATE OF "receivedAmount" ON public."ProjectPayment"
  FOR EACH ROW EXECUTE FUNCTION crm_finance_guard.record_receipt_delta();
CREATE CONSTRAINT TRIGGER receipt_application_commit AFTER INSERT ON crm_finance_guard.receipt_application
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION crm_finance_guard.check_receipt_commit();
ALTER FUNCTION crm_finance_guard.validate_receipt_application() OWNER TO crm_payment_receipt_guard;
ALTER FUNCTION crm_finance_guard.validate_receipt_allocation() OWNER TO crm_payment_receipt_guard;
ALTER FUNCTION crm_finance_guard.reject_provenance_mutation() OWNER TO crm_payment_receipt_guard;
ALTER FUNCTION crm_finance_guard.record_receipt_delta() OWNER TO crm_payment_receipt_guard;
ALTER FUNCTION crm_finance_guard.check_receipt_commit() OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA crm_finance_guard FROM PUBLIC, crm_finance_runtime;
COMMIT;
