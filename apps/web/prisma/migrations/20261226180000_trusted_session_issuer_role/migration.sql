-- Issue and verify sessions with separate database roles. Runtime credential
-- and auth endpoint cutover is performed together with the financial cutover.
BEGIN;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='crm_trusted_session_issuer') THEN
    CREATE ROLE crm_trusted_session_issuer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;
REVOKE crm_trusted_session_issuer FROM crm_finance_runtime,crm_finance_auth_broker;
REVOKE crm_payment_receipt_guard FROM crm_trusted_session_issuer;
REVOKE crm_finance_auth_broker FROM crm_trusted_session_issuer;
GRANT USAGE ON SCHEMA public TO crm_trusted_session_issuer;
GRANT SELECT (id,email,name,"passwordHash","isActive","deletedAt","lastLoginAt","updatedAt")
  ON public."User" TO crm_trusted_session_issuer;
GRANT UPDATE ("lastLoginAt","updatedAt") ON public."User" TO crm_trusted_session_issuer;
GRANT SELECT ON public."UserRole",public."Role" TO crm_trusted_session_issuer;
GRANT SELECT (id), INSERT (id,token,"userId","expiresAt","createdAt")
  ON public."RefreshToken" TO crm_trusted_session_issuer;
GRANT USAGE ON SCHEMA public TO crm_finance_auth_broker;
GRANT SELECT (id,email,name,"isActive","deletedAt") ON public."User" TO crm_finance_auth_broker;
GRANT SELECT ON public."RefreshToken",public."UserRole",public."Role" TO crm_finance_auth_broker;
GRANT SELECT (id,"managerId","deletedAt") ON public."Project" TO crm_finance_auth_broker;
COMMIT;
