-- FIN-D.3A execution authority foundation.
-- Adds the separate claim-execution grant audience and transaction-bound authority.
-- Financial postings remain fail-closed until migration 142 installs guards/reconciliation.
BEGIN;

ALTER TYPE public."ClaimSettlementProposalStatus" ADD VALUE IF NOT EXISTS 'EXECUTED';
ALTER TYPE public."ClaimEventType" ADD VALUE IF NOT EXISTS 'SETTLEMENT_EXECUTED';

ALTER TABLE public."ClaimSettlement"
  ADD COLUMN "executedBy" text,
  ADD COLUMN "executedAt" timestamp(3),
  ADD COLUMN "executionCommandKey" text;

ALTER TABLE public."ClaimSettlement"
  ADD CONSTRAINT "ClaimSettlement_executedBy_fkey" FOREIGN KEY ("executedBy") REFERENCES public."User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "ClaimSettlement_executionCommandKey_fkey" FOREIGN KEY ("executionCommandKey") REFERENCES public."FinancialCommand"("idempotencyKey") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE UNIQUE INDEX "ClaimSettlement_executionCommandKey_key" ON public."ClaimSettlement"("executionCommandKey");
CREATE INDEX "ClaimSettlement_executedBy_idx" ON public."ClaimSettlement"("executedBy");

-- One-time authority row bound to the transaction that created it. Runtime has no DML here.
CREATE TABLE crm_finance_guard.claim_settlement_authority (
  id uuid PRIMARY KEY,
  grant_jti uuid NOT NULL UNIQUE REFERENCES crm_finance_guard.operation_grant(jti) ON DELETE RESTRICT ON UPDATE RESTRICT,
  settlement_id text NOT NULL UNIQUE REFERENCES public."ClaimSettlement"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  claim_id text NOT NULL,
  project_id text NOT NULL,
  command_key text NOT NULL UNIQUE,
  actor_id text NOT NULL,
  session_hash text NOT NULL CHECK (session_hash ~ '^[0-9a-f]{64}$'),
  snapshot_hash text NOT NULL CHECK (snapshot_hash ~ '^[0-9a-f]{64}$'),
  expected_version integer NOT NULL CHECK (expected_version > 0),
  business_date date NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_txid bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  grant_consumed_at timestamptz NOT NULL,
  grant_consumed_txid bigint NOT NULL,
  CHECK (grant_consumed_txid = created_txid)
);
ALTER TABLE crm_finance_guard.claim_settlement_authority OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON TABLE crm_finance_guard.claim_settlement_authority FROM PUBLIC,
  crm_finance_runtime, crm_finance_auth_broker, crm_trusted_session_issuer,
  crm_identity_guard, crm_governance_guard, crm_governance_svc, crm_payment_received_guard, crm_wip_guard;

-- Guard-role privileges needed by the SECURITY DEFINER authority RPC.
GRANT SELECT ON public."Project", public."ClaimCase", public."ClaimSettlement", public."ClaimSettlementLine" TO crm_payment_receipt_guard;
GRANT SELECT, INSERT ON public."FinancialCommand" TO crm_payment_receipt_guard;
GRANT UPDATE ("id") ON public."Project", public."ClaimCase", public."ClaimSettlement" TO crm_payment_receipt_guard;
GRANT UPDATE ("idempotencyKey") ON public."FinancialCommand" TO crm_payment_receipt_guard;

-- Reusable signed-grant payload verification with an explicit audience.
CREATE OR REPLACE FUNCTION crm_finance_guard.verify_payload_for(p_payload text, p_mac text, p_aud text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  raw_payload bytea;
  supplied_mac bytea;
  expected_mac bytea;
  claims jsonb;
  signing_key crm_finance_guard.auth_keyver%ROWTYPE;
  issued timestamptz;
  starts timestamptz;
  expires timestamptz;
  checked_at timestamptz;
  mismatch integer := 0;
  i integer;
BEGIN
  IF p_payload IS NULL OR p_mac IS NULL OR p_aud IS NULL OR length(p_payload) > 8192
     OR p_payload !~ '^[A-Za-z0-9_-]+$' OR p_mac !~ '^[A-Za-z0-9_-]{43}$' THEN
    RAISE EXCEPTION 'GRANT_INVALID';
  END IF;
  BEGIN
    raw_payload := decode(translate(p_payload, '-_', '+/') || repeat('=', (4 - length(p_payload) % 4) % 4), 'base64');
    supplied_mac := decode(translate(p_mac, '-_', '+/') || '=', 'base64');
    claims := convert_from(raw_payload, 'UTF8')::jsonb;
    IF jsonb_typeof(claims) <> 'object' OR
       NOT claims ?& ARRAY['iss','aud','jti','sub','sidHash','operationHash','iat','nbf','exp','keyVersion']
       OR (SELECT count(*) FROM jsonb_each(claims)) <> 10
       OR (SELECT count(*) FROM jsonb_object_keys(claims)) <> 10
       OR EXISTS (SELECT 1 FROM jsonb_each(claims) AS field(key, value)
          WHERE jsonb_typeof(value) IS DISTINCT FROM
            CASE WHEN key IN ('iat', 'nbf', 'exp') THEN 'number' ELSE 'string' END)
       OR claims->>'iss' IS DISTINCT FROM 'crm-auth-broker'
       OR claims->>'aud' IS DISTINCT FROM p_aud
       OR coalesce(claims->>'sub','') = ''
       OR coalesce(claims->>'keyVersion','') = ''
       OR coalesce(claims->>'sidHash','') !~ '^[0-9a-f]{64}$'
       OR coalesce(claims->>'operationHash','') !~ '^[0-9a-f]{64}$'
       OR coalesce(claims->>'jti','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR coalesce(claims->>'iat','') !~ '^[0-9]{1,12}$'
       OR coalesce(claims->>'nbf','') !~ '^[0-9]{1,12}$'
       OR coalesce(claims->>'exp','') !~ '^[0-9]{1,12}$' THEN
      RAISE EXCEPTION 'GRANT_INVALID';
    END IF;
    issued := to_timestamp((claims->>'iat')::bigint);
    starts := to_timestamp((claims->>'nbf')::bigint);
    expires := to_timestamp((claims->>'exp')::bigint);
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'GRANT_INVALID';
  END;
  SELECT * INTO signing_key FROM crm_finance_guard.auth_keyver
    WHERE version = claims->>'keyVersion' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'GRANT_INVALID'; END IF;
  expected_mac := public.hmac(raw_payload, signing_key.material, 'sha256');
  FOR i IN 0..31 LOOP
    mismatch := mismatch | (get_byte(supplied_mac, i) # get_byte(expected_mac, i));
  END LOOP;
  IF mismatch <> 0 THEN RAISE EXCEPTION 'GRANT_INVALID'; END IF;
  checked_at := clock_timestamp();
  IF signing_key.status = 'REVOKED' OR checked_at < signing_key.valid_from
     OR checked_at >= signing_key.valid_until OR issued < signing_key.valid_from
     OR expires > signing_key.valid_until
     OR (signing_key.status = 'RETIRING' AND checked_at >= signing_key.retire_at) THEN
    RAISE EXCEPTION 'GRANT_KEY_UNAVAILABLE';
  END IF;
  IF starts < issued OR expires <= starts OR expires > issued + interval '30 seconds'
     OR checked_at < starts OR checked_at >= expires THEN
    RAISE EXCEPTION 'GRANT_EXPIRED';
  END IF;
  RETURN claims;
END $$;
ALTER FUNCTION crm_finance_guard.verify_payload_for(text, text, text) OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.verify_payload_for(text, text, text) FROM PUBLIC, crm_finance_runtime;

-- Keep the receipt/refund audience contract unchanged; delegate to the shared verifier.
CREATE OR REPLACE FUNCTION crm_finance_guard.verify_payload(p_payload text, p_mac text)
RETURNS jsonb
LANGUAGE sql
SET search_path = pg_catalog, pg_temp
AS $$ SELECT crm_finance_guard.verify_payload_for(p_payload, p_mac, 'finance_receipt_rpc') $$;
ALTER FUNCTION crm_finance_guard.verify_payload(text, text) OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.verify_payload(text, text) FROM PUBLIC, crm_finance_runtime;

-- Broker registers a claim-execution grant into the same one-time grant journal,
-- but with a distinct audience that receipt/refund RPCs reject.
CREATE OR REPLACE FUNCTION crm_finance_guard.register_claim_execution_grant(p_payload text, p_mac text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE claims jsonb;
BEGIN
  claims := crm_finance_guard.verify_payload_for(p_payload, p_mac, 'claim_settlement_execute_rpc');
  IF NOT EXISTS (SELECT 1 FROM crm_finance_guard.auth_keyver
    WHERE version = claims->>'keyVersion' AND status = 'ACTIVE') THEN
    RAISE EXCEPTION 'GRANT_KEY_UNAVAILABLE';
  END IF;
  INSERT INTO crm_finance_guard.operation_grant
    (jti, subject, session_hash, operation_hash, key_version, issued_at, not_before, expires_at, payload_hash)
  VALUES ((claims->>'jti')::uuid, claims->>'sub', claims->>'sidHash',
    claims->>'operationHash', claims->>'keyVersion',
    to_timestamp((claims->>'iat')::bigint), to_timestamp((claims->>'nbf')::bigint),
    to_timestamp((claims->>'exp')::bigint), public.digest(p_payload, 'sha256'));
  RETURN (claims->>'jti')::uuid;
END $$;
ALTER FUNCTION crm_finance_guard.register_claim_execution_grant(text, text) OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.register_claim_execution_grant(text, text) FROM PUBLIC, crm_finance_runtime;
GRANT EXECUTE ON FUNCTION crm_finance_guard.register_claim_execution_grant(text, text) TO crm_finance_auth_broker;

-- Transaction-bound posting authority. Lock order:
-- keyring -> operation_grant -> U0 -> U1(User/RefreshToken) -> F3 -> FinancialCommand
-- -> Project -> ClaimCase -> ClaimSettlement -> authority.
CREATE OR REPLACE FUNCTION crm_finance_guard.authorize_claim_settlement_execution(
  p_payload text, p_mac text, p_operation text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  claims jsonb;
  operation jsonb;
  details jsonb;
  registered crm_finance_guard.operation_grant%ROWTYPE;
  v_command public."FinancialCommand"%ROWTYPE;
  project public."Project"%ROWTYPE;
  claim public."ClaimCase"%ROWTYPE;
  settlement public."ClaimSettlement"%ROWTYPE;
  v_jti uuid;
  v_claim_id text;
  v_settlement_id text;
  v_project_id text;
  v_expected integer;
  v_business_date date;
  v_snapshot text;
  v_command_key text;
  v_request_hash text;
  v_authority_id uuid;
BEGIN
  claims := crm_finance_guard.verify_payload_for(p_payload, p_mac, 'claim_settlement_execute_rpc');
  v_jti := (claims->>'jti')::uuid;

  IF p_operation IS NULL OR length(p_operation) > 65536 OR
     encode(public.digest(convert_to(p_operation, 'UTF8'), 'sha256'), 'hex') IS DISTINCT FROM claims->>'operationHash' THEN
    RAISE EXCEPTION 'GRANT_OPERATION_MISMATCH';
  END IF;

  SELECT * INTO registered FROM crm_finance_guard.operation_grant
    WHERE jti = v_jti FOR UPDATE;
  IF NOT FOUND OR registered.payload_hash IS DISTINCT FROM public.digest(p_payload, 'sha256') THEN
    RAISE EXCEPTION 'GRANT_UNREGISTERED';
  END IF;
  IF registered.consumed_at IS NOT NULL THEN RAISE EXCEPTION 'GRANT_ALREADY_CONSUMED'; END IF;

  BEGIN
    operation := p_operation::jsonb;
    IF jsonb_typeof(operation) <> 'object' OR (SELECT count(*) FROM jsonb_object_keys(operation)) <> 4
       OR NOT operation ?& ARRAY['endpoint','projectId','commandKey','details']
       OR jsonb_typeof(operation->'details') <> 'object' THEN
      RAISE EXCEPTION 'GRANT_OPERATION_INVALID';
    END IF;
    v_project_id := operation->>'projectId';
    v_command_key := operation->>'commandKey';
    details := operation->'details';
    IF coalesce(operation->>'endpoint','') <> 'claim-settlement.execute'
       OR coalesce(v_project_id,'') = '' OR length(v_project_id) > 128
       OR coalesce(v_command_key,'') = '' OR length(v_command_key) > 300
       OR left(v_command_key, 25) <> 'claim-settlement-execute:'
       OR (SELECT count(*) FROM jsonb_object_keys(details)) <> 5
       OR NOT details ?& ARRAY['claimId','settlementId','expectedVersion','businessDate','snapshotHash']
       OR coalesce(details->>'claimId','') = '' OR length(details->>'claimId') > 128
       OR coalesce(details->>'settlementId','') = '' OR length(details->>'settlementId') > 128
       OR coalesce(details->>'snapshotHash','') !~ '^[0-9a-f]{64}$'
       OR coalesce(details->>'businessDate','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       OR coalesce(details->>'expectedVersion','') !~ '^[1-9][0-9]{0,9}$' THEN
      RAISE EXCEPTION 'GRANT_OPERATION_INVALID';
    END IF;
    v_claim_id := details->>'claimId';
    v_settlement_id := details->>'settlementId';
    v_snapshot := details->>'snapshotHash';
    v_expected := (details->>'expectedVersion')::integer;
    v_business_date := (details->>'businessDate')::date;
    IF v_business_date < DATE '2000-01-01' OR v_business_date > DATE '9999-12-31' THEN
      RAISE EXCEPTION 'GRANT_OPERATION_INVALID';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'GRANT_OPERATION_INVALID' THEN RAISE; END IF;
    RAISE EXCEPTION 'GRANT_OPERATION_INVALID';
  END;

  -- Canonical identity/authorization locks before any domain row.
  PERFORM pg_advisory_xact_lock(hashtext('crm-user-administration'));
  PERFORM 1 FROM public."User"
    WHERE id = claims->>'sub' AND "isActive" AND "deletedAt" IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'GRANT_ACTOR_DENIED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public."UserRole" ur JOIN public."Role" r ON r.id = ur."roleId"
    WHERE ur."userId" = claims->>'sub' AND r.code = 'accountant') THEN
    RAISE EXCEPTION 'GRANT_ACTOR_DENIED';
  END IF;
  PERFORM 1 FROM public."RefreshToken"
    WHERE "userId" = claims->>'sub' AND token = claims->>'sidHash'
      AND "revokedAt" IS NULL AND "expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'GRANT_SESSION_DENIED'; END IF;

  PERFORM public.financial_period_lock();

  v_request_hash := encode(public.digest(convert_to(
    'CLAIM_SETTLEMENT_EXECUTE|' || v_claim_id || '|' || v_settlement_id || '|' ||
    v_expected::text || '|' || to_char(v_business_date, 'YYYY-MM-DD') || '|' || v_snapshot,
    'UTF8'), 'sha256'), 'hex');

  -- Claim/create the idempotent command before Project (approved order).
  INSERT INTO public."FinancialCommand"
    ("idempotencyKey","commandType","actorId","scopeKind","scopeId","projectId","requestHash","createdAt","updatedAt")
  VALUES (v_command_key, 'CLAIM_SETTLEMENT_EXECUTE', claims->>'sub', 'PROJECT',
    v_settlement_id, v_project_id, v_request_hash, now(), now())
  ON CONFLICT ("idempotencyKey") DO NOTHING
  RETURNING * INTO v_command;

  IF v_command."idempotencyKey" IS NULL THEN
    SELECT * INTO v_command FROM public."FinancialCommand" WHERE "idempotencyKey" = v_command_key FOR UPDATE;
    IF NOT FOUND OR v_command."commandType" <> 'CLAIM_SETTLEMENT_EXECUTE'
       OR v_command."actorId" <> claims->>'sub'
       OR v_command."scopeKind" <> 'PROJECT'
       OR v_command."scopeId" IS DISTINCT FROM v_settlement_id
       OR v_command."projectId" IS DISTINCT FROM v_project_id
       OR v_command."requestHash" <> v_request_hash THEN
      RAISE EXCEPTION 'CLAIM_EXECUTION_COMMAND_CONFLICT';
    END IF;
    IF v_command.status::text = 'POSTED' THEN
      IF NOT EXISTS (
        SELECT 1 FROM public."ClaimSettlement" s JOIN public."ClaimCase" c ON c.id = s."claimId"
        JOIN public."Project" p ON p.id = c."projectId"
        WHERE s.id = v_settlement_id AND s."claimId" = v_claim_id AND c."projectId" = v_project_id
          AND s.status::text = 'EXECUTED' AND p."deletedAt" IS NULL) THEN
        RAISE EXCEPTION 'CLAIM_EXECUTION_STATE_INVALID';
      END IF;
      -- Recheck expiry and live session, then consume the one-time grant for this replay.
      PERFORM crm_finance_guard.verify_payload_for(p_payload, p_mac, 'claim_settlement_execute_rpc');
      IF NOT EXISTS (SELECT 1 FROM public."User" u JOIN public."UserRole" ur ON ur."userId" = u.id
        JOIN public."Role" r ON r.id = ur."roleId" WHERE u.id = claims->>'sub'
          AND u."isActive" AND u."deletedAt" IS NULL AND r.code = 'accountant') THEN
        RAISE EXCEPTION 'GRANT_ACTOR_DENIED';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public."RefreshToken" WHERE "userId" = claims->>'sub'
        AND token = claims->>'sidHash' AND "revokedAt" IS NULL
        AND "expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')) THEN
        RAISE EXCEPTION 'GRANT_SESSION_DENIED';
      END IF;
      UPDATE crm_finance_guard.operation_grant
        SET claimed_txid = txid_current(), authorized_txid = txid_current(),
            authorized_operation = operation, consumed_at = clock_timestamp(), consumed_txid = txid_current()
        WHERE jti = v_jti AND consumed_at IS NULL;
      IF NOT FOUND THEN RAISE EXCEPTION 'GRANT_ALREADY_CONSUMED'; END IF;
      RETURN jsonb_build_object('status', 'REPLAY', 'commandKey', v_command."idempotencyKey",
        'result', v_command."resultJson");
    END IF;
    RAISE EXCEPTION 'CLAIM_EXECUTION_COMMAND_CONFLICT';
  END IF;

  SELECT * INTO project FROM public."Project"
    WHERE id = v_project_id AND "deletedAt" IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_EXECUTION_PROJECT_INVALID'; END IF;
  SELECT * INTO claim FROM public."ClaimCase"
    WHERE id = v_claim_id AND "projectId" = v_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_EXECUTION_SCOPE_INVALID'; END IF;
  SELECT * INTO settlement FROM public."ClaimSettlement"
    WHERE id = v_settlement_id AND "claimId" = v_claim_id FOR UPDATE;
  IF NOT FOUND OR settlement."requestHash" <> v_snapshot
     OR settlement.status::text <> 'APPROVED' OR settlement.version <> v_expected THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_STATE_INVALID';
  END IF;
  IF settlement."approvedBy" IS NULL OR settlement."approvedBy" = claims->>'sub' THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_INDEPENDENCE_REQUIRED';
  END IF;
  IF claim."operationStatus"::text NOT IN ('APPROVED','IN_PROGRESS','RESOLVED')
     OR claim."settlementStatus"::text <> 'PENDING' THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_STATE_INVALID';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public."ClaimSettlementLine" WHERE "settlementId" = v_settlement_id)
     OR EXISTS (SELECT 1 FROM public."ClaimSettlementLine"
       WHERE "settlementId" = v_settlement_id
         AND ("lineKind"::text <> 'REVENUE_CORRECTION'
           OR NOT (binding ? 'originalRevenueRecognitionId')
           OR "amountKopecks" <= 0)) THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_EFFECT_UNSUPPORTED';
  END IF;

  -- Revalidate after waiting for domain locks: signature/expiry, session, role, independence.
  PERFORM crm_finance_guard.verify_payload_for(p_payload, p_mac, 'claim_settlement_execute_rpc');
  IF NOT EXISTS (SELECT 1 FROM public."User" u JOIN public."UserRole" ur ON ur."userId" = u.id
    JOIN public."Role" r ON r.id = ur."roleId" WHERE u.id = claims->>'sub'
      AND u."isActive" AND u."deletedAt" IS NULL AND r.code = 'accountant') THEN
    RAISE EXCEPTION 'GRANT_ACTOR_DENIED';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public."RefreshToken" WHERE "userId" = claims->>'sub'
    AND token = claims->>'sidHash' AND "revokedAt" IS NULL
    AND "expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')) THEN
    RAISE EXCEPTION 'GRANT_SESSION_DENIED';
  END IF;
  IF settlement."approvedBy" = claims->>'sub' THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_INDEPENDENCE_REQUIRED';
  END IF;

  v_authority_id := gen_random_uuid();
  INSERT INTO crm_finance_guard.claim_settlement_authority
    (id, grant_jti, settlement_id, claim_id, project_id, command_key, actor_id, session_hash,
     snapshot_hash, expected_version, business_date, request_hash, created_txid, created_at,
     grant_consumed_at, grant_consumed_txid)
  VALUES (v_authority_id, v_jti, v_settlement_id, v_claim_id, v_project_id, v_command_key,
    claims->>'sub', claims->>'sidHash', v_snapshot, v_expected, v_business_date, v_request_hash,
    txid_current(), clock_timestamp(), clock_timestamp(), txid_current());

  UPDATE crm_finance_guard.operation_grant
    SET claimed_txid = txid_current(), authorized_txid = txid_current(),
        authorized_operation = operation, consumed_at = clock_timestamp(), consumed_txid = txid_current()
    WHERE jti = v_jti AND consumed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'GRANT_ALREADY_CONSUMED'; END IF;

  RETURN jsonb_build_object(
    'status', 'EXECUTE', 'authorityId', v_authority_id, 'requestHash', v_request_hash,
    'actorId', claims->>'sub', 'businessDate', to_char(v_business_date, 'YYYY-MM-DD'),
    'expectedVersion', v_expected, 'claimId', v_claim_id, 'settlementId', v_settlement_id,
    'commandKey', v_command_key);
END $$;
ALTER FUNCTION crm_finance_guard.authorize_claim_settlement_execution(text, text, text) OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.authorize_claim_settlement_execution(text, text, text)
  FROM PUBLIC, crm_finance_auth_broker, crm_trusted_session_issuer, crm_identity_guard, crm_governance_guard,
       crm_governance_svc, crm_payment_receipt_guard, crm_payment_received_guard, crm_wip_guard;
GRANT EXECUTE ON FUNCTION crm_finance_guard.authorize_claim_settlement_execution(text, text, text) TO crm_finance_runtime;

-- Authority rows are immutable evidence; they are never usable outside their creating transaction.
CREATE TRIGGER claim_settlement_authority_no_update_delete BEFORE UPDATE OR DELETE
  ON crm_finance_guard.claim_settlement_authority
  FOR EACH ROW EXECUTE FUNCTION public.crm_claim_mutation_blocked();
CREATE TRIGGER claim_settlement_authority_no_truncate BEFORE TRUNCATE
  ON crm_finance_guard.claim_settlement_authority
  FOR EACH STATEMENT EXECUTE FUNCTION public.crm_claim_mutation_blocked();

COMMIT;
