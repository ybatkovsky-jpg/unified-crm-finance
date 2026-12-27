-- C6-SEC-02A: recheck the signing key after waiting on its row lock, using
-- PostgreSQL wall-clock time. This is a forward migration so databases that
-- already applied migration 119 receive the same hardened consume_grant().
BEGIN;
CREATE OR REPLACE FUNCTION crm_finance_guard.consume_grant(p_jti uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE signing_key crm_finance_guard.auth_keyver%ROWTYPE; checked_at timestamptz;
BEGIN
  SELECT k.* INTO signing_key FROM crm_finance_guard.auth_keyver k JOIN crm_finance_guard.operation_grant g
    ON g.key_version=k.version WHERE g.jti=p_jti AND g.authorized_txid=txid_current() FOR SHARE OF k;
  IF NOT FOUND THEN RAISE EXCEPTION 'GRANT_CONSUME_DENIED'; END IF;
  checked_at := clock_timestamp();
  IF signing_key.status='REVOKED' OR checked_at>=signing_key.valid_until OR checked_at<signing_key.valid_from
    OR (signing_key.status='RETIRING' AND checked_at>=signing_key.retire_at) THEN
    RAISE EXCEPTION 'GRANT_KEY_UNAVAILABLE';
  END IF;
  UPDATE crm_finance_guard.operation_grant
    SET consumed_at = clock_timestamp(), consumed_txid = txid_current()
    WHERE jti = p_jti AND claimed_txid = txid_current() AND authorized_txid = txid_current()
      AND consumed_at IS NULL AND expires_at > clock_timestamp();
  IF NOT FOUND THEN RAISE EXCEPTION 'GRANT_CONSUME_DENIED'; END IF;
END $$;
COMMIT;
