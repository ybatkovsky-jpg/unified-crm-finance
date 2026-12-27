-- Install the cutover mechanism. Activation is an explicit privileged
-- maintenance transaction after the trusted auth service is available.
BEGIN;
CREATE TABLE crm_finance_guard.receipt_cutover (
  singleton boolean PRIMARY KEY CHECK (singleton),
  version text NOT NULL,
  activated_at timestamptz NOT NULL
);
CREATE TABLE crm_finance_guard.received_boundary (
  stage_id text PRIMARY KEY,
  boundary_at timestamptz NOT NULL,
  cutover_version text NOT NULL,
  opening_kopecks bigint NOT NULL CHECK (opening_kopecks >= 0),
  verified_from_start boolean NOT NULL CHECK (NOT verified_from_start OR opening_kopecks = 0)
);
ALTER TABLE crm_finance_guard.receipt_cutover OWNER TO crm_payment_receipt_guard;
ALTER TABLE crm_finance_guard.received_boundary OWNER TO crm_payment_receipt_guard;
ALTER TABLE crm_finance_guard.receipt_application ADD COLUMN cutover_version text;
ALTER TABLE crm_finance_guard.refund_application ADD COLUMN cutover_version text;
REVOKE ALL ON crm_finance_guard.receipt_cutover,crm_finance_guard.received_boundary
  FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker;
CREATE TRIGGER received_boundary_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON crm_finance_guard.received_boundary
  FOR EACH STATEMENT EXECUTE FUNCTION crm_finance_guard.reject_provenance_mutation();
CREATE TRIGGER receipt_cutover_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON crm_finance_guard.receipt_cutover
  FOR EACH STATEMENT EXECUTE FUNCTION crm_finance_guard.reject_provenance_mutation();

CREATE FUNCTION crm_finance_guard.stamp_provenance_cutover()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  SELECT version INTO NEW.cutover_version FROM crm_finance_guard.receipt_cutover WHERE singleton;
  RETURN NEW;
END $$;
ALTER FUNCTION crm_finance_guard.stamp_provenance_cutover() OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.stamp_provenance_cutover() FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker;
CREATE TRIGGER stamp_receipt_cutover BEFORE INSERT ON crm_finance_guard.receipt_application
  FOR EACH ROW EXECUTE FUNCTION crm_finance_guard.stamp_provenance_cutover();
CREATE TRIGGER stamp_refund_cutover BEFORE INSERT ON crm_finance_guard.refund_application
  FOR EACH ROW EXECUTE FUNCTION crm_finance_guard.stamp_provenance_cutover();

CREATE FUNCTION crm_finance_guard.stage_boundary_and_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE active_version text;
BEGIN
  SELECT version INTO active_version FROM crm_finance_guard.receipt_cutover WHERE singleton;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW."receivedAmount"<>0 OR NEW."transactionId" IS NOT NULL OR NEW.status<>'planned'
      THEN RAISE EXCEPTION 'RECEIPT_STAGE_OPENING_DENIED'; END IF;
    INSERT INTO crm_finance_guard.received_boundary(stage_id,boundary_at,cutover_version,opening_kopecks,verified_from_start)
      VALUES(NEW.id,clock_timestamp(),active_version,0,true);
  ELSIF NEW."receivedAmount">OLD."receivedAmount" AND NOT EXISTS (
    SELECT 1 FROM crm_finance_guard.receipt_application WHERE created_txid=txid_current() AND cutover_version=active_version
  ) THEN RAISE EXCEPTION 'RECEIPT_STAGE_DELTA_UNAUTHORIZED';
  ELSIF NEW."receivedAmount"<OLD."receivedAmount" AND NOT EXISTS (
    SELECT 1 FROM crm_finance_guard.refund_application WHERE created_txid=txid_current() AND cutover_version=active_version
  ) THEN RAISE EXCEPTION 'REFUND_STAGE_DELTA_UNAUTHORIZED';
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION crm_finance_guard.stage_boundary_and_guard() OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.stage_boundary_and_guard() FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker;
CREATE TRIGGER zz_sec01_stage_boundary AFTER INSERT OR UPDATE OF "receivedAmount" ON public."ProjectPayment"
  FOR EACH ROW EXECUTE FUNCTION crm_finance_guard.stage_boundary_and_guard();

CREATE FUNCTION crm_finance_guard.protect_stage_plan_history()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM crm_finance_guard.receipt_cutover WHERE singleton)
    AND (TG_OP='DELETE' OR NEW."plannedAmount" IS DISTINCT FROM OLD."plannedAmount"
      OR NEW."plannedPercent" IS DISTINCT FROM OLD."plannedPercent" OR NEW."paymentType" IS DISTINCT FROM OLD."paymentType")
    AND (OLD."receivedAmount"<>0 OR OLD."transactionId" IS NOT NULL
      OR EXISTS(SELECT 1 FROM public."FinanceCreditMovement" WHERE "targetPaymentId"=OLD.id)
      OR EXISTS(SELECT 1 FROM public."ProjectPaymentRefund" WHERE "targetPaymentId"=OLD.id))
    THEN RAISE EXCEPTION 'RECEIPT_STAGE_HAS_HISTORY'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION crm_finance_guard.protect_stage_plan_history() OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.protect_stage_plan_history() FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker;
CREATE TRIGGER sec01_stage_plan_history BEFORE UPDATE OF "plannedAmount","plannedPercent","paymentType" OR DELETE
  ON public."ProjectPayment" FOR EACH ROW EXECUTE FUNCTION crm_finance_guard.protect_stage_plan_history();

GRANT DELETE ON public."ProjectPayment" TO crm_payment_receipt_guard;
CREATE FUNCTION crm_finance_guard.delete_empty_stage(p_payload text,p_mac text,p_operation text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE claims jsonb; operation jsonb; stage_id text; project_id text;
BEGIN
  claims := crm_finance_guard.authorize_grant(p_payload,p_mac,p_operation);
  operation := p_operation::jsonb;
  IF operation->>'endpoint' <> 'project-payment.delete' OR jsonb_typeof(operation->'details'->'stageId') <> 'string'
    OR coalesce(operation->'details'->>'stageId','') = '' OR (SELECT count(*) FROM jsonb_object_keys(operation->'details')) <> 1
    THEN RAISE EXCEPTION 'RECEIPT_OPERATION_INVALID'; END IF;
  stage_id := operation->'details'->>'stageId'; project_id := operation->>'projectId';
  PERFORM 1 FROM public."Project" WHERE id=project_id AND "deletedAt" IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RECEIPT_PROJECT_MISSING'; END IF;
  PERFORM 1 FROM public."ProjectPayment" WHERE id=stage_id AND "projectId"=project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RECEIPT_STAGE_MISMATCH'; END IF;
  IF EXISTS(SELECT 1 FROM public."ProjectPayment" WHERE id=stage_id AND ("receivedAmount"<>0 OR "transactionId" IS NOT NULL))
    OR EXISTS(SELECT 1 FROM public."FinanceCreditMovement" WHERE "targetPaymentId"=stage_id)
    OR EXISTS(SELECT 1 FROM public."ProjectPaymentRefund" WHERE "targetPaymentId"=stage_id)
    THEN RAISE EXCEPTION 'RECEIPT_STAGE_HAS_HISTORY'; END IF;
  DELETE FROM public."ProjectPayment" WHERE id=stage_id;
  PERFORM crm_finance_guard.consume_grant((claims->>'jti')::uuid);
  RETURN jsonb_build_object('id',stage_id);
END $$;
ALTER FUNCTION crm_finance_guard.delete_empty_stage(text,text,text) OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.delete_empty_stage(text,text,text) FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker;

CREATE FUNCTION crm_finance_guard.require_active_grant_for_cash()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE endpoint text; command_key text; project_id text; amount bigint; actor_id text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM crm_finance_guard.receipt_cutover WHERE singleton) THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME='Transaction' THEN
    IF NEW.source='manual' AND NEW."paymentType" IS NOT NULL AND NEW.type='income'
      AND NEW.status='confirmed' AND NEW."deletedAt" IS NULL THEN RAISE EXCEPTION 'RECEIPT_LEGACY_WRITER_DENIED'; END IF;
    IF NEW.source NOT IN ('client_receipt','client_refund') THEN RETURN NEW; END IF;
    endpoint := NEW.source; command_key := NEW."externalId"; project_id := NEW."projectId";
    amount := (NEW.amount*100)::bigint; actor_id := NEW."createdBy";
  ELSE
    IF NEW.kind NOT IN ('CLIENT_RECEIPT','CLIENT_REFUND') THEN RETURN NEW; END IF;
    endpoint := lower(NEW.kind); command_key := NEW."commandKey"; project_id := NEW."projectId";
    amount := NEW."amountKopecks"; actor_id := NEW."createdBy";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM crm_finance_guard.operation_grant g
    WHERE g.authorized_txid=txid_current() AND g.consumed_at IS NULL AND g.expires_at>clock_timestamp() AND g.subject=actor_id
      AND g.authorized_operation->>'commandKey'=command_key AND g.authorized_operation->>'projectId'=project_id
      AND g.authorized_operation->'details'->>'amountKopecks'=amount::text
      AND ((endpoint='client_receipt' AND g.authorized_operation->>'endpoint' IN ('project-payment.record','bank.confirm-receipt'))
        OR (endpoint='client_refund' AND g.authorized_operation->>'endpoint' IN ('client-refund.credit','client-refund.advance'))))
    THEN RAISE EXCEPTION 'RECEIPT_CASH_WRITER_DENIED'; END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION crm_finance_guard.require_active_grant_for_cash() OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.require_active_grant_for_cash() FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker;
CREATE TRIGGER sec01_cash_transaction_guard BEFORE INSERT OR UPDATE ON public."Transaction"
  FOR EACH ROW EXECUTE FUNCTION crm_finance_guard.require_active_grant_for_cash();
CREATE TRIGGER sec01_cash_document_guard BEFORE INSERT ON public."FinanceCashDocument"
  FOR EACH ROW EXECUTE FUNCTION crm_finance_guard.require_active_grant_for_cash();

CREATE FUNCTION crm_finance_guard.require_refund_application()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM crm_finance_guard.receipt_cutover WHERE singleton) THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME='FinanceCreditMovement' THEN
    IF NEW.kind NOT IN ('RELEASE','REFUND') OR NOT EXISTS (
      SELECT 1 FROM public."FinanceCredit" WHERE id=NEW."creditId" AND kind='CLIENT_OVERPAYMENT') THEN RETURN NEW; END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM crm_finance_guard.refund_application
    WHERE command_key=NEW."commandKey" AND actor_id=NEW."createdBy" AND created_txid=txid_current() AND cutover_version IS NOT NULL)
    THEN RAISE EXCEPTION 'REFUND_WRITER_DENIED'; END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION crm_finance_guard.require_refund_application() OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.require_refund_application() FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker;
CREATE TRIGGER sec01_refund_allocation_guard BEFORE INSERT ON public."ProjectPaymentRefund"
  FOR EACH ROW EXECUTE FUNCTION crm_finance_guard.require_refund_application();
CREATE TRIGGER sec01_refund_movement_guard BEFORE INSERT ON public."FinanceCreditMovement"
  FOR EACH ROW EXECUTE FUNCTION crm_finance_guard.require_refund_application();

CREATE FUNCTION crm_finance_guard.require_cash_provenance_commit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM crm_finance_guard.receipt_cutover WHERE singleton) THEN RETURN NULL; END IF;
  IF NEW.kind='CLIENT_RECEIPT' AND NOT EXISTS (
    SELECT 1 FROM crm_finance_guard.receipt_application WHERE cash_document_id=NEW.id AND cutover_version IS NOT NULL AND created_txid=txid_current()
  ) THEN RAISE EXCEPTION 'RECEIPT_PROVENANCE_MISSING';
  ELSIF NEW.kind='CLIENT_REFUND' AND NOT EXISTS (
    SELECT 1 FROM crm_finance_guard.refund_application WHERE cash_document_id=NEW.id AND cutover_version IS NOT NULL AND created_txid=txid_current()
  ) THEN RAISE EXCEPTION 'REFUND_PROVENANCE_MISSING';
  END IF;
  RETURN NULL;
END $$;
ALTER FUNCTION crm_finance_guard.require_cash_provenance_commit() OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.require_cash_provenance_commit() FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker;
CREATE CONSTRAINT TRIGGER sec01_cash_provenance_commit AFTER INSERT ON public."FinanceCashDocument"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION crm_finance_guard.require_cash_provenance_commit();

CREATE VIEW crm_finance_guard.stage_received_integrity AS
WITH receipt AS (
  SELECT a.stage_id,sum(d.amount_kopecks) AS amount FROM crm_finance_guard.receipt_stage_delta d
    JOIN crm_finance_guard.receipt_stage_allocation a ON a.id=d.allocation_id
    JOIN crm_finance_guard.receipt_application r ON r.id=a.application_id WHERE r.cutover_version IS NOT NULL GROUP BY a.stage_id
), refund AS (
  SELECT r."targetPaymentId" AS stage_id,sum(d.amount_kopecks) AS amount FROM crm_finance_guard.refund_stage_delta d
    JOIN public."ProjectPaymentRefund" r ON r.id=d.refund_id
    JOIN crm_finance_guard.refund_application a ON a.cash_document_id=r."cashDocumentId"
    WHERE a.cutover_version IS NOT NULL GROUP BY r."targetPaymentId"
)
SELECT b.stage_id,b.boundary_at,b.cutover_version,b.opening_kopecks,b.verified_from_start,
  coalesce(receipt.amount,0) AS receipts_kopecks,coalesce(refund.amount,0) AS refunds_kopecks,
  coalesce(receipt.amount,0)-coalesce(refund.amount,0) AS verified_net_delta_kopecks,
  p."receivedAmount"*100 AS current_kopecks,
  p."receivedAmount"*100=b.opening_kopecks+coalesce(receipt.amount,0)-coalesce(refund.amount,0) AS reconciled,
  NOT b.verified_from_start OR b.opening_kopecks<>0 AS historical_unverified
FROM crm_finance_guard.received_boundary b JOIN public."ProjectPayment" p ON p.id=b.stage_id
LEFT JOIN receipt ON receipt.stage_id=b.stage_id LEFT JOIN refund ON refund.stage_id=b.stage_id;
ALTER VIEW crm_finance_guard.stage_received_integrity OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON crm_finance_guard.stage_received_integrity FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker;
CREATE VIEW crm_finance_guard.refund_document_integrity AS
SELECT d.id AS cash_document_id,d."projectId" AS project_id,
  a.cutover_version IS NULL OR EXISTS (
    SELECT 1 FROM public."ProjectPaymentRefund" r LEFT JOIN crm_finance_guard.received_boundary b ON b.stage_id=r."targetPaymentId"
    WHERE r."cashDocumentId"=d.id AND (b.stage_id IS NULL OR NOT b.verified_from_start OR b.opening_kopecks<>0)
  ) OR EXISTS (
    SELECT 1 FROM public."FinanceCreditMovement" m LEFT JOIN crm_finance_guard.received_boundary b ON b.stage_id=m."targetPaymentId"
    WHERE m."commandKey"=d."commandKey" AND m.kind='RELEASE'
      AND (b.stage_id IS NULL OR NOT b.verified_from_start OR b.opening_kopecks<>0)
  ) OR EXISTS (
    SELECT 1 FROM public."FinanceCreditMovement" m JOIN public."FinanceCredit" c ON c.id=m."creditId"
    LEFT JOIN crm_finance_guard.receipt_application r ON r.cash_document_id=c."sourceCashDocumentId"
    WHERE m."cashDocumentId"=d.id AND m.kind='REFUND' AND r.cutover_version IS NULL
  ) AS historical_unverified
FROM public."FinanceCashDocument" d LEFT JOIN crm_finance_guard.refund_application a ON a.cash_document_id=d.id
WHERE d.kind='CLIENT_REFUND';
ALTER VIEW crm_finance_guard.refund_document_integrity OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON crm_finance_guard.refund_document_integrity FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker;
CREATE VIEW crm_finance_guard.cutover_status AS
SELECT EXISTS(SELECT 1 FROM crm_finance_guard.receipt_cutover WHERE singleton) AS active;
ALTER VIEW crm_finance_guard.cutover_status OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON crm_finance_guard.cutover_status FROM PUBLIC,crm_finance_auth_broker;
GRANT USAGE ON SCHEMA crm_finance_guard TO crm_finance_runtime;
GRANT SELECT ON crm_finance_guard.cutover_status TO crm_finance_runtime;

-- Owner-only activation. Locks and grants roll back together on any failure.
-- The final deployment invokes this in a maintenance transaction after drain.
CREATE FUNCTION crm_finance_guard.activate_receipt_cutover()
RETURNS void LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE at_time timestamptz;
BEGIN
  PERFORM set_config('lock_timeout','3000ms',true);
  PERFORM pg_advisory_xact_lock(hashtext('crm-user-administration'));
  PERFORM pg_advisory_xact_lock(19261216,45);
  LOCK TABLE public."ProjectPayment",public."ProjectPaymentRefund",public."FinanceCashDocument",
    public."FinanceCreditMovement",public."Transaction",public."FinanceCredit",public."FinancialCommand" IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM crm_finance_guard.receipt_cutover WHERE singleton) THEN RAISE EXCEPTION 'RECEIPT_CUTOVER_ALREADY_ACTIVE'; END IF;
  at_time := clock_timestamp();
  INSERT INTO crm_finance_guard.received_boundary(stage_id,boundary_at,cutover_version,opening_kopecks,verified_from_start)
    SELECT id,at_time,'SEC01-V5',("receivedAmount"*100)::bigint,false FROM public."ProjectPayment" ORDER BY id;
  INSERT INTO crm_finance_guard.receipt_cutover VALUES(true,'SEC01-V5',at_time);

  REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON public."ProjectPayment" FROM PUBLIC,crm_finance_runtime;
  REVOKE INSERT ("receivedAmount","transactionId"),UPDATE ("receivedAmount","transactionId")
    ON public."ProjectPayment" FROM PUBLIC,crm_finance_runtime;
  GRANT SELECT ON public."ProjectPayment" TO crm_finance_runtime;
  GRANT INSERT (id,"projectId","paymentType","plannedPercent","plannedAmount",status,"dueDate",notes,"createdAt","updatedAt")
    ON public."ProjectPayment" TO crm_finance_runtime;
  GRANT UPDATE ("paymentType","plannedPercent","plannedAmount",status,"receivedAt","dueDate",notes,"updatedAt")
    ON public."ProjectPayment" TO crm_finance_runtime;
  REVOKE ALL ON public."ProjectPaymentRefund" FROM PUBLIC,crm_finance_runtime;
  GRANT SELECT ON public."ProjectPaymentRefund" TO crm_finance_runtime;
  REVOKE ALL ON public."ProjectPaymentReceivedJournal" FROM PUBLIC,crm_finance_runtime;
  REVOKE ALL ON SEQUENCE public."ProjectPaymentReceivedJournal_id_seq" FROM PUBLIC,crm_finance_runtime;
  GRANT SELECT ON public."Transaction",public."FinanceCashDocument",public."FinanceCredit",
    public."FinanceCreditMovement",public."ApprovalRequest",public."Contact",public."Role",public."UserRole",
    public."RefreshToken",public."BankTransaction",public."BankStatement",public."TransactionMatchingAudit",
    public."UnresolvedTransaction",public."Category",public."FinanceOutbox" TO crm_finance_runtime;
  -- Existing deferred credit balance guard locks the credit row at COMMIT.
  -- finance_credit_guard forbids changing its identity.
  GRANT UPDATE (id) ON public."FinanceCredit" TO crm_finance_runtime;
  REVOKE INSERT ON public."RefreshToken" FROM PUBLIC,crm_finance_runtime;
  REVOKE INSERT(id,token,"userId","expiresAt","createdAt","revokedAt","userAgent",ip) ON public."RefreshToken" FROM PUBLIC,crm_finance_runtime;
  REVOKE CREATE ON SCHEMA public FROM PUBLIC,crm_finance_runtime;
  REVOKE SELECT ON public."User" FROM PUBLIC,crm_finance_runtime;
  REVOKE SELECT ("passwordHash") ON public."User" FROM PUBLIC,crm_finance_runtime;
  GRANT SELECT (id,email,name,"isActive","deletedAt") ON public."User" TO crm_finance_runtime;
  REVOKE crm_payment_receipt_guard,crm_finance_auth_broker,crm_trusted_session_issuer FROM crm_finance_runtime;
  GRANT USAGE ON SCHEMA crm_finance_guard TO crm_finance_runtime;
  GRANT EXECUTE ON FUNCTION crm_finance_guard.post_manual_receipt(text,text,text),
    crm_finance_guard.post_bank_receipt(text,text,text),crm_finance_guard.post_client_refund(text,text,text),
    crm_finance_guard.delete_empty_stage(text,text,text) TO crm_finance_runtime;
  GRANT SELECT ON crm_finance_guard.stage_received_integrity,crm_finance_guard.refund_document_integrity TO crm_finance_runtime;
  -- Existing project-retention trigger needs a row lock; give the trusted
  -- trigger function that capability instead of exposing Project UPDATE.
  ALTER FUNCTION public.require_active_financial_project() OWNER TO crm_payment_receipt_guard;
  ALTER FUNCTION public.require_active_financial_project() SECURITY DEFINER;
  ALTER FUNCTION public.require_active_financial_project() SET search_path = pg_catalog, public, pg_temp;
  REVOKE ALL ON FUNCTION public.require_active_financial_project() FROM PUBLIC,crm_finance_runtime;
END $$;
REVOKE ALL ON FUNCTION crm_finance_guard.activate_receipt_cutover() FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker,crm_trusted_session_issuer;
COMMIT;
