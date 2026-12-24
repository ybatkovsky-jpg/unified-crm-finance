-- FIN-B.4 FINAL-T13: runtime DML on WorkshopWipLot is forbidden; only guard-owned trigger functions write it.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_wip_guard') THEN
    CREATE ROLE crm_wip_guard NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO crm_wip_guard;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO crm_wip_guard;

ALTER TABLE "WorkshopWipLot" OWNER TO crm_wip_guard;
ALTER FUNCTION workshop_wip_movement_validate() OWNER TO crm_wip_guard;
ALTER FUNCTION workshop_wip_issue_creates_lot() OWNER TO crm_wip_guard;
ALTER FUNCTION workshop_wip_lot_reconcile() OWNER TO crm_wip_guard;
ALTER FUNCTION workshop_wip_lot_internal_only() OWNER TO crm_wip_guard;
ALTER FUNCTION workshop_wip_lot_no_truncate() OWNER TO crm_wip_guard;
ALTER FUNCTION workshop_wip_movement_validate() SECURITY DEFINER;
ALTER FUNCTION workshop_wip_issue_creates_lot() SECURITY DEFINER;
ALTER FUNCTION workshop_wip_lot_reconcile() SECURITY DEFINER;
ALTER FUNCTION workshop_wip_movement_validate() SET search_path = pg_catalog, public;
ALTER FUNCTION workshop_wip_issue_creates_lot() SET search_path = pg_catalog, public;
ALTER FUNCTION workshop_wip_lot_reconcile() SET search_path = pg_catalog, public;
ALTER FUNCTION workshop_wip_lot_internal_only() SET search_path = pg_catalog, public;

REVOKE ALL ON TABLE "WorkshopWipLot" FROM PUBLIC;
REVOKE ALL ON TABLE "WorkshopWipLot" FROM crm_finance_runtime;
GRANT SELECT ON TABLE "WorkshopWipLot" TO crm_finance_runtime;
REVOKE ALL ON TABLE "WorkshopWipLot" FROM crm_wip_guard;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "WorkshopWipLot" TO crm_wip_guard;

-- Runtime application role must not inherit ownership/guard privileges.
REVOKE crm_wip_guard FROM crm_finance_runtime;
