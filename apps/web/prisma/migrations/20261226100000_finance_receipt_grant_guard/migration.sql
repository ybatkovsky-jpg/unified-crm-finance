-- SEC01-C foundation. No receipt writer or runtime grant is switched by this migration.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_payment_receipt_guard') THEN
    CREATE ROLE crm_payment_receipt_guard NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_finance_auth_broker') THEN
    CREATE ROLE crm_finance_auth_broker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;
REVOKE crm_payment_receipt_guard FROM crm_finance_runtime;
REVOKE crm_payment_receipt_guard FROM crm_finance_auth_broker;
REVOKE crm_finance_auth_broker FROM crm_finance_runtime;
CREATE SCHEMA crm_finance_guard AUTHORIZATION crm_payment_receipt_guard;
REVOKE ALL ON SCHEMA crm_finance_guard FROM PUBLIC, crm_finance_runtime;

CREATE TABLE crm_finance_guard.auth_keyver (
  version text PRIMARY KEY,
  material bytea NOT NULL CHECK (octet_length(material) >= 32),
  status text NOT NULL CHECK (status IN ('ACTIVE', 'RETIRING', 'REVOKED')),
  valid_from timestamptz NOT NULL,
  valid_until timestamptz NOT NULL CHECK (valid_until > valid_from),
  retire_at timestamptz,
  revoked_at timestamptz,
  revoke_reason text,
  CHECK (status <> 'RETIRING' OR retire_at IS NOT NULL),
  CHECK (status <> 'REVOKED' OR revoked_at IS NOT NULL)
);
CREATE UNIQUE INDEX auth_keyver_single_active ON crm_finance_guard.auth_keyver ((status))
  WHERE status = 'ACTIVE';

CREATE TABLE crm_finance_guard.operation_grant (
  jti uuid PRIMARY KEY,
  subject text NOT NULL,
  session_hash text NOT NULL CHECK (session_hash ~ '^[0-9a-f]{64}$'),
  operation_hash text NOT NULL CHECK (operation_hash ~ '^[0-9a-f]{64}$'),
  key_version text NOT NULL REFERENCES crm_finance_guard.auth_keyver(version),
  issued_at timestamptz NOT NULL,
  not_before timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  payload_hash bytea NOT NULL CHECK (octet_length(payload_hash) = 32),
  claimed_txid bigint,
  authorized_txid bigint,
  authorized_operation jsonb,
  consumed_at timestamptz,
  consumed_txid bigint,
  CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '30 seconds'),
  CHECK (not_before >= issued_at AND not_before < expires_at),
  CHECK ((consumed_at IS NULL) = (consumed_txid IS NULL))
);

ALTER TABLE crm_finance_guard.auth_keyver OWNER TO crm_payment_receipt_guard;
ALTER TABLE crm_finance_guard.operation_grant OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON ALL TABLES IN SCHEMA crm_finance_guard FROM PUBLIC, crm_finance_runtime;
GRANT USAGE ON SCHEMA public TO crm_payment_receipt_guard;
GRANT SELECT ON public."User", public."UserRole", public."Role", public."RefreshToken" TO crm_payment_receipt_guard;
-- Row locks require UPDATE privilege on at least one column.
GRANT UPDATE (id) ON public."User", public."RefreshToken" TO crm_payment_receipt_guard;

-- Private verification primitive. The future broker registration and financial RPC
-- must call this inside their own transactions. The key lock serializes revocation.
CREATE FUNCTION crm_finance_guard.verify_payload(p_payload text, p_mac text)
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
  IF p_payload IS NULL OR p_mac IS NULL OR length(p_payload) > 8192
     OR p_payload !~ '^[A-Za-z0-9_-]+$' OR p_mac !~ '^[A-Za-z0-9_-]{43}$' THEN
    RAISE EXCEPTION 'GRANT_INVALID';
  END IF;
  BEGIN
    raw_payload := decode(translate(p_payload, '-_', '+/') || repeat('=', (4 - length(p_payload) % 4) % 4), 'base64');
    supplied_mac := decode(translate(p_mac, '-_', '+/') || '=', 'base64');
    claims := convert_from(raw_payload, 'UTF8')::jsonb;
    IF jsonb_typeof(claims) <> 'object' OR
       NOT claims ?& ARRAY['iss','aud','jti','sub','sidHash','operationHash','iat','nbf','exp','keyVersion']
       OR (SELECT count(*) FROM jsonb_object_keys(claims)) <> 10
       OR EXISTS (SELECT 1 FROM jsonb_each(claims) AS field(key, value)
          WHERE jsonb_typeof(value) IS DISTINCT FROM
            CASE WHEN key IN ('iat', 'nbf', 'exp') THEN 'number' ELSE 'string' END)
       OR claims->>'iss' IS DISTINCT FROM 'crm-auth-broker'
       OR claims->>'aud' IS DISTINCT FROM 'finance_receipt_rpc'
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
ALTER FUNCTION crm_finance_guard.verify_payload(text, text) OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.verify_payload(text, text) FROM PUBLIC, crm_finance_runtime;

-- Register before returning the token from the future broker. Registration never
-- changes an existing JTI; the broker has to issue a fresh one on collision.
CREATE FUNCTION crm_finance_guard.register_grant(p_payload text, p_mac text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE claims jsonb;
BEGIN
  claims := crm_finance_guard.verify_payload(p_payload, p_mac);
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

-- The future RPC must check fresh session/role and domain invariants before
-- any financial mutation. This function only authenticates and locks the grant.
CREATE FUNCTION crm_finance_guard.lock_grant(p_payload text, p_mac text, p_operation text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  claims jsonb;
  registered crm_finance_guard.operation_grant%ROWTYPE;
BEGIN
  claims := crm_finance_guard.verify_payload(p_payload, p_mac);
  IF p_operation IS NULL OR length(p_operation) > 65536 OR
     encode(public.digest(convert_to(p_operation, 'UTF8'), 'sha256'), 'hex') IS DISTINCT FROM claims->>'operationHash' THEN
    RAISE EXCEPTION 'GRANT_OPERATION_MISMATCH';
  END IF;
  SELECT * INTO registered FROM crm_finance_guard.operation_grant
    WHERE jti = (claims->>'jti')::uuid FOR UPDATE;
  IF NOT FOUND OR registered.payload_hash IS DISTINCT FROM public.digest(p_payload, 'sha256') THEN
    RAISE EXCEPTION 'GRANT_UNREGISTERED';
  END IF;
  IF registered.consumed_at IS NOT NULL THEN RAISE EXCEPTION 'GRANT_ALREADY_CONSUMED'; END IF;
  -- Recheck wall clock and retirement window after waiting for the JTI lock.
  PERFORM crm_finance_guard.verify_payload(p_payload, p_mac);
  UPDATE crm_finance_guard.operation_grant SET claimed_txid = txid_current(), authorized_txid = NULL,
    authorized_operation = NULL
    WHERE jti = registered.jti;
  RETURN claims;
END $$;

-- Private transaction-final operation. Financial RPC calls this in the same
-- transaction as its financial effects, after locking and validating the grant.
CREATE FUNCTION crm_finance_guard.consume_grant(p_jti uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE crm_finance_guard.operation_grant
    SET consumed_at = clock_timestamp(), consumed_txid = txid_current()
    WHERE jti = p_jti AND claimed_txid = txid_current() AND authorized_txid = txid_current()
      AND consumed_at IS NULL AND expires_at > clock_timestamp();
  IF NOT FOUND THEN RAISE EXCEPTION 'GRANT_CONSUME_DENIED'; END IF;
END $$;

-- Admission into the canonical financial lock order. Domain checks and effects
-- will use the returned subject in the future trusted RPC.
CREATE FUNCTION crm_finance_guard.authorize_grant(p_payload text, p_mac text, p_operation text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE claims jsonb; operation jsonb;
BEGIN
  claims := crm_finance_guard.lock_grant(p_payload, p_mac, p_operation);
  BEGIN
    operation := p_operation::jsonb;
    IF jsonb_typeof(operation) <> 'object' OR
      NOT operation ?& ARRAY['endpoint','projectId','commandKey','details']
      OR (SELECT count(*) FROM jsonb_object_keys(operation)) <> 4
      OR jsonb_typeof(operation->'details') <> 'object'
      OR coalesce(operation->>'endpoint', '') NOT IN ('project-payment.record','bank.confirm-receipt','client-refund.advance','client-refund.credit','project-payment.delete')
      OR coalesce(operation->>'projectId', '') = '' OR coalesce(operation->>'commandKey', '') = '' THEN
      RAISE EXCEPTION 'GRANT_OPERATION_INVALID';
    END IF;
  EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'GRANT_OPERATION_INVALID';
  END;
  PERFORM pg_advisory_xact_lock(hashtext('crm-user-administration'));
  PERFORM 1 FROM public."User"
    WHERE id = claims->>'sub' AND "isActive" AND "deletedAt" IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'GRANT_ACTOR_DENIED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public."UserRole" ur JOIN public."Role" r ON r.id = ur."roleId"
    WHERE ur."userId" = claims->>'sub' AND r.code IN ('admin', 'director', 'accountant')) THEN
    RAISE EXCEPTION 'GRANT_ACTOR_DENIED';
  END IF;
  PERFORM 1 FROM public."RefreshToken"
    WHERE "userId" = claims->>'sub' AND token = claims->>'sidHash'
      AND "revokedAt" IS NULL AND "expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'GRANT_SESSION_DENIED'; END IF;
  PERFORM pg_advisory_xact_lock_shared(19261216, 45);
  PERFORM crm_finance_guard.verify_payload(p_payload, p_mac);
  IF NOT EXISTS (SELECT 1 FROM public."RefreshToken" WHERE "userId" = claims->>'sub'
    AND token = claims->>'sidHash' AND "revokedAt" IS NULL
    AND "expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')) THEN
    RAISE EXCEPTION 'GRANT_SESSION_DENIED';
  END IF;
  UPDATE crm_finance_guard.operation_grant SET authorized_txid = txid_current(), authorized_operation = operation
    WHERE jti = (claims->>'jti')::uuid AND claimed_txid = txid_current();
  RETURN claims;
END $$;
ALTER FUNCTION crm_finance_guard.register_grant(text, text) OWNER TO crm_payment_receipt_guard;
ALTER FUNCTION crm_finance_guard.lock_grant(text, text, text) OWNER TO crm_payment_receipt_guard;
ALTER FUNCTION crm_finance_guard.consume_grant(uuid) OWNER TO crm_payment_receipt_guard;
ALTER FUNCTION crm_finance_guard.authorize_grant(text, text, text) OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA crm_finance_guard FROM PUBLIC, crm_finance_runtime;
GRANT USAGE ON SCHEMA crm_finance_guard TO crm_finance_auth_broker;
GRANT EXECUTE ON FUNCTION crm_finance_guard.register_grant(text, text) TO crm_finance_auth_broker;
COMMIT;
