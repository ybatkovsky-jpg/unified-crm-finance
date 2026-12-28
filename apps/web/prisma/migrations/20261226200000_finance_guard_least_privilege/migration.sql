-- C6-SEC-02A: trusted roles receive only the rows/columns their approved
-- bodies actually read or lock. No runtime membership is granted here.
BEGIN;
REVOKE SELECT ON ALL TABLES IN SCHEMA public FROM crm_payment_received_guard;
GRANT SELECT ON public."ProjectPayment",public."ProjectPaymentReceivedJournal" TO crm_payment_received_guard;
REVOKE ALL ON FUNCTION public.finance_payment_received_journal_immutable(),
  public.finance_project_payment_refund_journal(),public.finance_project_payment_received_guard(),
  public.finance_project_payment_received_commit_guard(),public.finance_project_payment_received_prelock()
  FROM PUBLIC,crm_finance_runtime;

REVOKE SELECT ON ALL TABLES IN SCHEMA public FROM crm_wip_guard;
GRANT SELECT ON public."WarehouseTransaction",public."InventoryValuationLedger",public."InventoryValuation",
  public."Production",public."WorkshopWipOperation",public."WorkshopWipMovement",public."WorkshopWipLot",
  public."CostEvent" TO crm_wip_guard;
REVOKE ALL ON FUNCTION public.workshop_wip_movement_validate(),public.workshop_wip_issue_creates_lot(),
  public.workshop_wip_lot_reconcile(),public.workshop_wip_lot_internal_only(),public.workshop_wip_lot_no_truncate()
  FROM PUBLIC,crm_finance_runtime;

-- The receipt guard only authenticates/locks the actor and session during grant
-- admission. In particular it must never read User.passwordHash or session
-- metadata beyond what authorize_grant() actually uses.
REVOKE SELECT ON public."User",public."UserRole",public."Role",public."RefreshToken"
  FROM crm_payment_receipt_guard;
GRANT SELECT (id,"isActive","deletedAt") ON public."User" TO crm_payment_receipt_guard;
GRANT SELECT ("userId","roleId") ON public."UserRole" TO crm_payment_receipt_guard;
GRANT SELECT (id,code) ON public."Role" TO crm_payment_receipt_guard;
GRANT SELECT ("userId",token,"revokedAt","expiresAt") ON public."RefreshToken" TO crm_payment_receipt_guard;
-- FOR UPDATE / FOR SHARE require UPDATE on at least one column even when the
-- statement reads only other columns. User FOR UPDATE serializes user
-- administration; RefreshToken FOR SHARE needs only this row-lock capability
-- on id, never UPDATE on token/userId/revokedAt/expiresAt.
GRANT UPDATE (id) ON public."User", public."RefreshToken" TO crm_payment_receipt_guard;

-- The read-only auth broker reads only the tuple fields selected by
-- createTrustedSessionAuthority(); it never needs session metadata or role
-- descriptions outside these columns.
REVOKE SELECT ON public."RefreshToken",public."UserRole",public."Role"
  FROM crm_finance_auth_broker;
GRANT SELECT (id,"userId",token,"revokedAt","expiresAt") ON public."RefreshToken" TO crm_finance_auth_broker;
GRANT SELECT ("userId","roleId") ON public."UserRole" TO crm_finance_auth_broker;
GRANT SELECT (id,code) ON public."Role" TO crm_finance_auth_broker;

-- The trusted issuer needs passwordHash for credential verification and
-- lastLoginAt/updatedAt for login bookkeeping. Its role lookup is limited to
-- the join key and code actually returned in the session claims.
REVOKE SELECT ON public."UserRole",public."Role" FROM crm_trusted_session_issuer;
GRANT SELECT ("userId","roleId") ON public."UserRole" TO crm_trusted_session_issuer;
GRANT SELECT (id,code) ON public."Role" TO crm_trusted_session_issuer;

REVOKE crm_payment_received_guard,crm_wip_guard FROM crm_finance_runtime;
REVOKE CREATE ON SCHEMA public FROM PUBLIC,crm_finance_runtime,crm_payment_received_guard,crm_wip_guard,
  crm_payment_receipt_guard,crm_finance_auth_broker,crm_trusted_session_issuer;
ALTER DEFAULT PRIVILEGES FOR ROLE crm_payment_received_guard REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE crm_wip_guard REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE crm_payment_receipt_guard REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
COMMIT;
