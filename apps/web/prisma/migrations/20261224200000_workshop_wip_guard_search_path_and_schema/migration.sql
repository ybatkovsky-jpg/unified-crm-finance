-- FIN-B.4 SEC-102-01: lock schema creation and put pg_temp last in SECURITY DEFINER search_path.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM crm_finance_runtime;
GRANT USAGE ON SCHEMA public TO crm_finance_runtime;
GRANT USAGE ON SCHEMA public TO crm_wip_guard;

ALTER FUNCTION workshop_wip_movement_validate() SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION workshop_wip_issue_creates_lot() SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION workshop_wip_lot_reconcile() SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION workshop_wip_lot_internal_only() SET search_path = pg_catalog, public, pg_temp;
