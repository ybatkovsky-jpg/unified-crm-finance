-- C6-SEC-02B.1: identity-guard session access foundation and audit hardening.
-- Installation only: runtime's legacy RefreshToken SELECT is intentionally kept
-- until the explicit governance cutover in a later package.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_identity_guard') THEN
    CREATE ROLE crm_identity_guard NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_governance_guard') THEN
    CREATE ROLE crm_governance_guard NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END $$;

ALTER ROLE crm_identity_guard NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
ALTER ROLE crm_governance_guard NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;

REVOKE crm_identity_guard,crm_governance_guard FROM
  crm_finance_runtime,crm_finance_auth_broker,crm_trusted_session_issuer,
  crm_payment_receipt_guard,crm_payment_received_guard,crm_wip_guard;

CREATE SCHEMA crm_identity_guard AUTHORIZATION crm_identity_guard;
CREATE SCHEMA crm_governance AUTHORIZATION crm_governance_guard;

REVOKE ALL ON SCHEMA crm_identity_guard FROM
  PUBLIC,crm_finance_runtime,crm_finance_auth_broker,crm_trusted_session_issuer,
  crm_governance_guard,crm_payment_receipt_guard,crm_payment_received_guard,crm_wip_guard;
REVOKE ALL ON SCHEMA crm_governance FROM
  PUBLIC,crm_finance_runtime,crm_finance_auth_broker,crm_trusted_session_issuer,
  crm_identity_guard,crm_payment_receipt_guard,crm_payment_received_guard,crm_wip_guard;
REVOKE CREATE ON SCHEMA public FROM
  PUBLIC,crm_finance_runtime,crm_identity_guard,crm_governance_guard;

-- Row-lock-only identity role. It can read the fingerprint columns required to
-- validate a live session, but never passwordHash or session metadata such as
-- userAgent/ip. UPDATE(id) is the minimal PostgreSQL row-lock privilege, not a
-- data-maintenance grant; the identity guard has no INSERT/DELETE on these tables.
GRANT USAGE ON SCHEMA public TO crm_identity_guard;
GRANT SELECT (id,email,name,"isActive","deletedAt") ON public."User" TO crm_identity_guard;
GRANT UPDATE (id) ON public."User" TO crm_identity_guard;
GRANT SELECT ("userId","roleId") ON public."UserRole" TO crm_identity_guard;
GRANT SELECT (id,code) ON public."Role" TO crm_identity_guard;
GRANT SELECT (id,"userId",token,"revokedAt","expiresAt") ON public."RefreshToken" TO crm_identity_guard;
GRANT UPDATE (id) ON public."RefreshToken" TO crm_identity_guard;

CREATE FUNCTION crm_identity_guard.resolve_session(p_token_digest text)
RETURNS TABLE (
  user_id text,
  email text,
  name text,
  role_codes text[],
  sid uuid,
  expires_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_token_digest IS NULL OR p_token_digest !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT u.id::text, u.email, u.name,
      array_agg(DISTINCT r.code ORDER BY r.code)::text[],
      rt.id::uuid, (rt."expiresAt" AT TIME ZONE 'UTC')
    FROM public."RefreshToken" rt
    JOIN public."User" u ON u.id = rt."userId"
    JOIN public."UserRole" ur ON ur."userId" = u.id
    JOIN public."Role" r ON r.id = ur."roleId"
    WHERE rt.token = p_token_digest
      AND rt."revokedAt" IS NULL
      AND rt."expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
      AND u."isActive"
      AND u."deletedAt" IS NULL
    GROUP BY u.id, u.email, u.name, rt.id, rt."expiresAt"
    HAVING count(*) > 0;
END $$;

CREATE FUNCTION crm_identity_guard.lock_session(p_token_digest text)
RETURNS TABLE (
  user_id text,
  email text,
  name text,
  role_codes text[],
  sid uuid,
  expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_user_id text;
  v_sid text;
BEGIN
  IF p_token_digest IS NULL OR p_token_digest !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;
  SELECT rt."userId", rt.id INTO v_user_id, v_sid
  FROM public."RefreshToken" rt
  WHERE rt.token = p_token_digest;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  -- Canonical identity order: U0 advisory -> User (by id) -> RefreshToken (by id).
  PERFORM pg_advisory_xact_lock(hashtext('crm-user-administration'));
  PERFORM 1 FROM public."User" WHERE id = v_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM 1 FROM public."RefreshToken" WHERE id = v_sid FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT u.id::text, u.email, u.name,
      array_agg(DISTINCT r.code ORDER BY r.code)::text[],
      rt.id::uuid, (rt."expiresAt" AT TIME ZONE 'UTC')
    FROM public."RefreshToken" rt
    JOIN public."User" u ON u.id = rt."userId"
    JOIN public."UserRole" ur ON ur."userId" = u.id
    JOIN public."Role" r ON r.id = ur."roleId"
    WHERE rt.id = v_sid
      AND rt."userId" = v_user_id
      AND rt.token = p_token_digest
      AND rt."revokedAt" IS NULL
      AND rt."expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
      AND u."isActive"
      AND u."deletedAt" IS NULL
    GROUP BY u.id, u.email, u.name, rt.id, rt."expiresAt"
    HAVING count(*) > 0;
END $$;

ALTER FUNCTION crm_identity_guard.resolve_session(text) OWNER TO crm_identity_guard;
ALTER FUNCTION crm_identity_guard.lock_session(text) OWNER TO crm_identity_guard;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA crm_identity_guard FROM
  PUBLIC,crm_finance_runtime,crm_finance_auth_broker,crm_trusted_session_issuer,
  crm_governance_guard,crm_payment_receipt_guard,crm_payment_received_guard,crm_wip_guard;
GRANT USAGE ON SCHEMA crm_identity_guard TO crm_finance_runtime;
GRANT EXECUTE ON FUNCTION crm_identity_guard.resolve_session(text) TO crm_finance_runtime;
GRANT EXECUTE ON FUNCTION crm_identity_guard.lock_session(text) TO crm_finance_runtime;

-- Audit history: the existing row trigger also blocks UPDATE/DELETE under
-- replication role; a statement trigger rejects TRUNCATE. Application roles
-- never own the table or triggers and have no direct INSERT on AuditLog.
ALTER TABLE public."AuditLog" ENABLE ALWAYS TRIGGER audit_append_only;
CREATE FUNCTION public.reject_audit_truncate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'audit: append-only evidence' USING ERRCODE = '23503';
END $$;
REVOKE ALL ON FUNCTION public.reject_audit_truncate() FROM
  PUBLIC,crm_finance_runtime,crm_finance_auth_broker,crm_trusted_session_issuer,
  crm_payment_receipt_guard,crm_payment_received_guard,crm_wip_guard,
  crm_identity_guard,crm_governance_guard;
CREATE TRIGGER audit_no_truncate
  BEFORE TRUNCATE ON public."AuditLog"
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_audit_truncate();
ALTER TABLE public."AuditLog" ENABLE ALWAYS TRIGGER audit_no_truncate;

COMMIT;
