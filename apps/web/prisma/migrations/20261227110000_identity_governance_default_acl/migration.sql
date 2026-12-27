-- C6-SEC-02B.1 remediation (B1-R06): future functions owned by the new guard
-- roles must never inherit PUBLIC EXECUTE. Migration 129 stays immutable.
BEGIN;
ALTER DEFAULT PRIVILEGES FOR ROLE crm_identity_guard REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE crm_governance_guard REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
COMMIT;
