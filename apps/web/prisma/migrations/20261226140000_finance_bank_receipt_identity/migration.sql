-- Exact bank identity rules used by the forthcoming private bank receipt RPC.
BEGIN;
GRANT SELECT ON public."BankTransaction", public."BankStatement", public."TransactionMatchingAudit",
  public."UnresolvedTransaction" TO crm_payment_receipt_guard;
CREATE FUNCTION crm_finance_guard.bank_external_id(p_account text, p_row public."BankTransaction")
RETURNS text LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN nullif(p_account,'') IS NULL OR nullif(p_row."externalId",'') IS NULL THEN NULL
  ELSE encode(public.digest(convert_to(
    '[' || to_json(p_account)::text || ',' || to_json(p_row."externalId")::text || ',' || to_json(p_row.direction)::text || ',' ||
      to_json(to_char(p_row."transactionDate",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text || ',' ||
      to_json(trim_scale(p_row.amount)::text)::text || ',' ||
      coalesce(to_json(coalesce(nullif(p_row."counterpartyAccount",''), nullif(p_row."counterpartyInn",''), p_row."counterpartyName"))::text,'null') ||
    ']', 'UTF8'), 'sha256'),'hex') END;
$$;

CREATE FUNCTION crm_finance_guard.bank_rows_overlap(
  a_account text, a public."BankTransaction", b_account text, b public."BankTransaction"
)
RETURNS boolean LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  WITH evidence AS (
    SELECT coalesce(nullif(a."counterpartyAccount",''), nullif(a."counterpartyInn",''), a."counterpartyName") AS a_party,
      coalesce(nullif(b."counterpartyAccount",''), nullif(b."counterpartyInn",''), b."counterpartyName") AS b_party
  )
  SELECT CASE
    WHEN nullif(a_account,'') IS NOT NULL AND nullif(b_account,'') IS NOT NULL AND a_account <> b_account THEN false
    WHEN nullif(a_account,'') IS NOT NULL AND nullif(b_account,'') IS NOT NULL
      AND nullif(a."externalId",'') IS NOT NULL AND nullif(b."externalId",'') IS NOT NULL
      AND nullif(a_party,'') IS NOT NULL AND nullif(b_party,'') IS NOT NULL
      THEN a_account = b_account AND a."externalId" = b."externalId" AND a.direction = b.direction
        AND a."transactionDate" = b."transactionDate" AND a_party = b_party
    ELSE a."transactionDate" = b."transactionDate" AND a.amount = b.amount AND a.direction = b.direction
      AND a."externalId" IS NOT DISTINCT FROM b."externalId"
      AND a."counterpartyAccount" IS NOT DISTINCT FROM b."counterpartyAccount"
      AND a."counterpartyInn" IS NOT DISTINCT FROM b."counterpartyInn"
      AND a."counterpartyName" IS NOT DISTINCT FROM b."counterpartyName"
      AND a."paymentPurpose" IS NOT DISTINCT FROM b."paymentPurpose"
    END FROM evidence;
$$;
ALTER FUNCTION crm_finance_guard.bank_external_id(text,public."BankTransaction") OWNER TO crm_payment_receipt_guard;
ALTER FUNCTION crm_finance_guard.bank_rows_overlap(text,public."BankTransaction",text,public."BankTransaction") OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.bank_external_id(text,public."BankTransaction"),
  crm_finance_guard.bank_rows_overlap(text,public."BankTransaction",text,public."BankTransaction")
  FROM PUBLIC, crm_finance_runtime, crm_finance_auth_broker;
COMMIT;
