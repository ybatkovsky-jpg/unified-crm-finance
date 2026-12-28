-- C6-SEC-02B.2: dedicated governance-service login and logout-only database path.
-- No admin/approval DML, no runtime fallback and no secret is embedded here.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_governance_svc') THEN
    CREATE ROLE crm_governance_svc LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END $$;
ALTER ROLE crm_governance_svc LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
REVOKE crm_identity_guard,crm_governance_guard FROM crm_governance_svc;

GRANT USAGE ON SCHEMA crm_identity_guard TO crm_governance_guard,crm_governance_svc;
GRANT EXECUTE ON FUNCTION crm_identity_guard.resolve_session(text) TO crm_governance_svc;
GRANT EXECUTE ON FUNCTION crm_identity_guard.lock_session(text) TO crm_governance_guard;

GRANT SELECT (id,token,"userId","revokedAt","expiresAt") ON public."RefreshToken" TO crm_governance_guard;
GRANT UPDATE ("revokedAt") ON public."RefreshToken" TO crm_governance_guard;

CREATE FUNCTION crm_governance.logout_session(p_token_digest text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE changed boolean := false;
BEGIN
  IF p_token_digest IS NULL OR p_token_digest !~ '^[0-9a-f]{64}$' THEN
    RETURN false;
  END IF;
  -- identity-guard lock_session performs the canonical U0 -> User -> RefreshToken
  -- row-lock chain. The outer UPDATE sees only an exact digest match and only
  -- fills revokedAt when it is still NULL, so repeat calls are idempotent.
  PERFORM * FROM crm_identity_guard.lock_session(p_token_digest);
  UPDATE public."RefreshToken"
    SET "revokedAt" = clock_timestamp()
    WHERE token = p_token_digest AND "revokedAt" IS NULL;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed;
END $$;

ALTER FUNCTION crm_governance.logout_session(text) OWNER TO crm_governance_guard;
REVOKE ALL ON FUNCTION crm_governance.logout_session(text) FROM
  PUBLIC,crm_finance_runtime,crm_finance_auth_broker,crm_trusted_session_issuer,
  crm_payment_receipt_guard,crm_payment_received_guard,crm_wip_guard,crm_identity_guard;
GRANT USAGE ON SCHEMA crm_governance TO crm_governance_svc;
GRANT EXECUTE ON FUNCTION crm_governance.logout_session(text) TO crm_governance_svc;

COMMIT;
