-- Private incoming bank receipt RPC, sharing guarded financial effects with
-- the manual receipt transaction. Supplier/invoice matching stays on its path.
BEGIN;
GRANT UPDATE (id) ON public."BankStatement" TO crm_payment_receipt_guard;
GRANT UPDATE ("matchingStatus","updatedAt") ON public."BankTransaction" TO crm_payment_receipt_guard;
GRANT UPDATE (status,"resolvedAt","updatedAt") ON public."UnresolvedTransaction" TO crm_payment_receipt_guard;
GRANT INSERT ON public."TransactionMatchingAudit" TO crm_payment_receipt_guard;

CREATE FUNCTION crm_finance_guard.post_bank_receipt(p_payload text,p_mac text,p_operation text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  claims jsonb;
  operation jsonb;
  details jsonb;
  bank_id text;
  project_id text;
  stage_id text;
  actor_id text;
  external_id text;
  account_number text;
  receipt_key text;
  bank_row public."BankTransaction"%ROWTYPE;
  stage public."ProjectPayment"%ROWTYPE;
  existing public."Transaction"%ROWTYPE;
  audit public."TransactionMatchingAudit"%ROWTYPE;
  existing_count bigint;
  now_at timestamptz;
  utc_now timestamp;
  original_overpayment text;
  result jsonb;
BEGIN
  claims := crm_finance_guard.authorize_grant(p_payload,p_mac,p_operation);
  operation := p_operation::jsonb;
  details := operation->'details';
  IF operation->>'endpoint' <> 'bank.confirm-receipt' OR
    NOT details ?& ARRAY['bankTransactionId','stageId','amountKopecks','transactionDate']
    OR (SELECT count(*) FROM jsonb_object_keys(details)) <> 4
    OR coalesce(details->>'bankTransactionId','') = '' OR coalesce(details->>'stageId','') = ''
    OR coalesce(details->>'amountKopecks','') !~ '^[1-9][0-9]{0,14}$'
    OR coalesce(details->>'transactionDate','') = '' THEN RAISE EXCEPTION 'BANK_RECEIPT_OPERATION_INVALID'; END IF;
  bank_id := details->>'bankTransactionId';
  project_id := operation->>'projectId';
  stage_id := details->>'stageId';
  actor_id := claims->>'sub';
  SELECT * INTO bank_row FROM public."BankTransaction" WHERE id = bank_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'BANK_RECEIPT_MISSING'; END IF;
  SELECT "accountNumber" INTO account_number FROM public."BankStatement" WHERE id = bank_row."statementId";
  external_id := coalesce(crm_finance_guard.bank_external_id(account_number,bank_row),bank_row.id);
  PERFORM pg_advisory_xact_lock(hashtextextended(external_id,0));
  SELECT * INTO bank_row FROM public."BankTransaction" WHERE id = bank_id FOR UPDATE;
  IF NOT FOUND OR bank_row."matchingStatus" = 'ignored' OR bank_row.direction <> 'incoming'
    THEN RAISE EXCEPTION 'BANK_RECEIPT_UNAVAILABLE'; END IF;
  SELECT "accountNumber" INTO account_number FROM public."BankStatement" WHERE id = bank_row."statementId" FOR SHARE;
  IF external_id IS DISTINCT FROM coalesce(crm_finance_guard.bank_external_id(account_number,bank_row),bank_row.id)
    THEN RAISE EXCEPTION 'BANK_RECEIPT_CHANGED'; END IF;
  receipt_key := 'bank-receipt:' || external_id;
  IF operation->>'commandKey' IS DISTINCT FROM receipt_key OR
    bank_row.amount * 100 <> (details->>'amountKopecks')::bigint THEN RAISE EXCEPTION 'BANK_RECEIPT_CHANGED'; END IF;
  BEGIN
    IF bank_row."transactionDate" IS DISTINCT FROM ((details->>'transactionDate')::timestamptz AT TIME ZONE 'UTC')
      THEN RAISE EXCEPTION 'BANK_RECEIPT_CHANGED'; END IF;
  EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'BANK_RECEIPT_CHANGED';
  END;
  PERFORM 1 FROM public."Project" WHERE id = project_id AND "deletedAt" IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RECEIPT_PROJECT_MISSING'; END IF;
  SELECT * INTO stage FROM public."ProjectPayment" WHERE id = stage_id AND "projectId" = project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RECEIPT_STAGE_MISMATCH'; END IF;
  SELECT count(*) INTO existing_count FROM public."Transaction"
    WHERE (source = 'import' AND "externalId" IN (bank_id,external_id))
      OR (source = 'client_receipt' AND "externalId" = receipt_key);
  IF existing_count > 1 THEN RAISE EXCEPTION 'BANK_RECEIPT_DUPLICATE'; END IF;
  IF existing_count = 1 THEN
    SELECT * INTO existing FROM public."Transaction"
      WHERE (source = 'import' AND "externalId" IN (bank_id,external_id))
        OR (source = 'client_receipt' AND "externalId" = receipt_key) FOR SHARE;
    SELECT * INTO audit FROM public."TransactionMatchingAudit"
      WHERE "bankTransactionId" = bank_id AND method = 'operator_confirmation' ORDER BY "createdAt" LIMIT 1;
    IF NOT FOUND OR existing."deletedAt" IS NOT NULL OR existing.status <> 'confirmed'
      OR existing."projectId" IS DISTINCT FROM project_id OR existing."invoiceId" IS NOT NULL
      OR existing."paymentType" IS DISTINCT FROM stage."paymentType" OR existing.amount <> bank_row.amount
      OR existing.type <> 'income' OR existing.date <> bank_row."transactionDate" OR audit."invoiceId" IS NOT NULL
      OR split_part(audit.notes,';',1) IS DISTINCT FROM 'Этап оплаты ' || stage_id
      THEN RAISE EXCEPTION 'BANK_RECEIPT_CONFLICT'; END IF;
    original_overpayment := substring(audit.notes FROM ';overpaymentKopecks=([0-9]+)$');
    PERFORM crm_finance_guard.consume_grant((claims->>'jti')::uuid);
    RETURN jsonb_build_object('transactionId',existing.id,'projectId',project_id,'replayed',true,
      'stageOverpayment',original_overpayment::numeric/100);
  END IF;
  IF bank_row."matchingStatus" = 'matched' THEN RAISE EXCEPTION 'BANK_RECEIPT_CONFLICT'; END IF;
  IF EXISTS (SELECT 1 FROM public."BankTransaction" b JOIN public."BankStatement" s ON s.id=b."statementId"
    WHERE b.id <> bank_id AND b."transactionDate" = bank_row."transactionDate" AND b.direction = bank_row.direction
      AND (b.amount = bank_row.amount OR b."externalId" = bank_row."externalId")
      AND crm_finance_guard.bank_rows_overlap(account_number,bank_row,s."accountNumber",b))
    THEN RAISE EXCEPTION 'BANK_RECEIPT_DUPLICATE'; END IF;
  now_at := date_trunc('milliseconds',clock_timestamp());
  utc_now := now_at AT TIME ZONE 'UTC';
  result := crm_finance_guard.post_receipt_effects((claims->>'jti')::uuid,stage,bank_row."transactionDate",now_at,
    coalesce(bank_row."paymentPurpose",bank_row."counterpartyName",'Импорт банк-выписки'));
  INSERT INTO public."TransactionMatchingAudit" (id,"bankTransactionId","confidenceScore",method,decision,"matchedBy",notes)
    VALUES (gen_random_uuid()::text,bank_id,1,'operator_confirmation','manual',actor_id,
      'Этап оплаты ' || stage_id || ';overpaymentKopecks=' || (result->>'overpaymentKopecks'));
  UPDATE public."BankTransaction" SET "matchingStatus" = 'matched',"updatedAt" = utc_now WHERE id = bank_id;
  UPDATE public."UnresolvedTransaction" SET status = 'resolved',"resolvedAt" = utc_now,"updatedAt" = utc_now
    WHERE "bankTransactionId" = bank_id AND status = 'open';
  PERFORM crm_finance_guard.consume_grant((claims->>'jti')::uuid);
  RETURN jsonb_build_object('transactionId',result->>'transactionId','projectId',project_id,'replayed',false,
    'stageOverpayment',(result->>'overpaymentKopecks')::numeric/100);
END $$;
ALTER FUNCTION crm_finance_guard.post_bank_receipt(text,text,text) OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.post_bank_receipt(text,text,text)
  FROM PUBLIC, crm_finance_runtime, crm_finance_auth_broker;
COMMIT;
