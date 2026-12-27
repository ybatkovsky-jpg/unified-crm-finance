-- C6-SEC-02B.2 remediation B2-R01/R02/R05: logout has an explicit state machine
-- and checks token ownership INSIDE the locked transaction. Migration 131 stays
-- immutable; this forward migration replaces its three-argument-unsafe API.
BEGIN;

DROP FUNCTION crm_governance.logout_session(text);

CREATE FUNCTION crm_governance.logout_session(p_token_digest text, p_user_id text, p_sid text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_live boolean := false;
  v_sid text;
  v_user_id text;
  v_revoked_at timestamp;
  v_expires_at timestamp;
BEGIN
  IF p_token_digest IS NULL OR p_token_digest !~ '^[0-9a-f]{64}$'
     OR p_user_id IS NULL OR p_user_id = ''
     OR p_sid IS NULL OR p_sid = '' THEN
    RETURN 'INVALID';
  END IF;

  -- Canonical U0 -> User -> RefreshToken row locks. FOUND tells whether the
  -- session is currently usable (not revoked/expired, active non-deleted user,
  -- at least one role). It is captured before any other SQL statement.
  PERFORM * FROM crm_identity_guard.lock_session(p_token_digest);
  v_live := FOUND;

  SELECT id, "userId", "revokedAt", "expiresAt"
    INTO v_sid, v_user_id, v_revoked_at, v_expires_at
    FROM public."RefreshToken" WHERE token = p_token_digest;
  IF NOT FOUND THEN
    RETURN 'INVALID';
  END IF;

  -- Compare the bearer-derived identity with the locked row before deciding
  -- whether this call may mutate anything.
  IF v_sid IS DISTINCT FROM p_sid OR v_user_id IS DISTINCT FROM p_user_id THEN
    RETURN 'IDENTITY_MISMATCH';
  END IF;

  IF v_revoked_at IS NOT NULL THEN
    RETURN 'ALREADY_REVOKED';
  END IF;

  -- Prisma DateTime is timestamp-without-timezone stored in UTC.
  IF v_expires_at <= (clock_timestamp() AT TIME ZONE 'UTC') THEN
    UPDATE public."RefreshToken"
      SET "revokedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
      WHERE id = v_sid AND token = p_token_digest AND "revokedAt" IS NULL;
    IF FOUND THEN RETURN 'EXPIRED_REVOKED'; END IF;
    RETURN 'ALREADY_REVOKED';
  END IF;

  -- Not revoked and not expired, but the common authority did not find this
  -- session live (disabled/deleted user or no role): never treat as active.
  IF NOT v_live THEN
    RETURN 'INACTIVE';
  END IF;

  UPDATE public."RefreshToken"
    SET "revokedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
    WHERE id = v_sid AND token = p_token_digest AND "revokedAt" IS NULL;
  IF FOUND THEN RETURN 'ACTIVE_REVOKED'; END IF;
  RETURN 'ALREADY_REVOKED';
END $$;

ALTER FUNCTION crm_governance.logout_session(text,text,text) OWNER TO crm_governance_guard;
REVOKE ALL ON FUNCTION crm_governance.logout_session(text,text,text) FROM
  PUBLIC,crm_finance_runtime,crm_finance_auth_broker,crm_trusted_session_issuer,
  crm_payment_receipt_guard,crm_payment_received_guard,crm_wip_guard,crm_identity_guard;
GRANT EXECUTE ON FUNCTION crm_governance.logout_session(text,text,text) TO crm_governance_svc;

COMMIT;
