-- Exact legacy JSON.stringify ordering for already approved refund bindings
-- and current FinancialCommand replay hashes. Private helpers for refund RPC.
BEGIN;
CREATE FUNCTION crm_finance_guard.json_scalar_fields(p_value jsonb,p_keys text[])
RETURNS text LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(string_agg(to_json(k)::text || ':' ||
    CASE WHEN jsonb_typeof(p_value->k) = 'number' THEN trim_scale((p_value->>k)::numeric)::text
         ELSE coalesce((p_value->k)::text,'null') END, ',' ORDER BY n),'')
  FROM unnest(p_keys) WITH ORDINALITY AS fields(k,n);
$$;
CREATE FUNCTION crm_finance_guard.refund_allocation_json(p_value jsonb)
RETURNS text LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT '[' || coalesce(string_agg('{' ||
    crm_finance_guard.json_scalar_fields(item,ARRAY['stageId','amountKopecks']) || '}',',' ORDER BY n),'') || ']'
  FROM jsonb_array_elements(p_value) WITH ORDINALITY AS rows(item,n);
$$;
CREATE FUNCTION crm_finance_guard.refund_binding_fingerprint(p_binding jsonb)
RETURNS text LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE serialized text;
BEGIN
  IF p_binding->>'version' = '2' THEN
    serialized := '{' || crm_finance_guard.json_scalar_fields(p_binding,
      ARRAY['version','kind','projectId','creditId','sourceCashDocumentId','creditRefundKopecks'])
      || ',"releases":' || crm_finance_guard.refund_allocation_json(p_binding->'releases')
      || ',"directRefunds":' || crm_finance_guard.refund_allocation_json(p_binding->'directRefunds')
      || ',' || crm_finance_guard.json_scalar_fields(p_binding,ARRAY['amountKopecks','description']);
  ELSE
    serialized := '{' || crm_finance_guard.json_scalar_fields(p_binding,
      ARRAY['kind','projectId','creditId','sourceCashDocumentId','amountKopecks','description']);
  END IF;
  serialized := serialized || ',"recipient":{' || crm_finance_guard.json_scalar_fields(p_binding->'recipient',
    ARRAY['contactId','companyName','firstName','lastName','middleName','bankName','bankAccount','bankBik','bankCorrAccount']) || '}}';
  RETURN encode(public.digest(convert_to(serialized,'UTF8'),'sha256'),'hex');
END $$;
CREATE FUNCTION crm_finance_guard.refund_request_hash(p_binding jsonb,p_approval text)
RETURNS text LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE serialized text;
BEGIN
  IF p_binding->>'version' = '2' THEN
    serialized := '{"commandType":"CLIENT_REFUND",' || crm_finance_guard.json_scalar_fields(p_binding,
      ARRAY['version','projectId','amountKopecks','creditId','creditRefundKopecks'])
      || ',"releases":' || crm_finance_guard.refund_allocation_json(p_binding->'releases')
      || ',"directRefunds":' || crm_finance_guard.refund_allocation_json(p_binding->'directRefunds')
      || ',' || crm_finance_guard.json_scalar_fields(p_binding,ARRAY['description']);
  ELSE
    serialized := '{"commandType":"CLIENT_REFUND",' || crm_finance_guard.json_scalar_fields(p_binding,
      ARRAY['creditId','amountKopecks','description']);
  END IF;
  serialized := serialized || ',"approvalId":' || to_json(p_approval)::text || '}';
  RETURN encode(public.digest(convert_to(serialized,'UTF8'),'sha256'),'hex');
END $$;
ALTER FUNCTION crm_finance_guard.json_scalar_fields(jsonb,text[]) OWNER TO crm_payment_receipt_guard;
ALTER FUNCTION crm_finance_guard.refund_allocation_json(jsonb) OWNER TO crm_payment_receipt_guard;
ALTER FUNCTION crm_finance_guard.refund_binding_fingerprint(jsonb) OWNER TO crm_payment_receipt_guard;
ALTER FUNCTION crm_finance_guard.refund_request_hash(jsonb,text) OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.json_scalar_fields(jsonb,text[]),
  crm_finance_guard.refund_allocation_json(jsonb),crm_finance_guard.refund_binding_fingerprint(jsonb),
  crm_finance_guard.refund_request_hash(jsonb,text) FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker;
COMMIT;
