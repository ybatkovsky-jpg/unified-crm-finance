-- Private prototype of the manual receipt transaction. EXECUTE is deliberately
-- unavailable to runtime until the coordinated receipt/refund cutover.
BEGIN;
GRANT SELECT ON public."Category", public."FinanceCreditMovement", public."PeriodClose" TO crm_payment_receipt_guard;
GRANT UPDATE (id) ON public."Project", public."Category", public."FinanceCredit" TO crm_payment_receipt_guard;
GRANT INSERT ON public."FinancialCommand", public."Transaction", public."FinanceCashDocument",
  public."FinanceCredit", public."AuditLog" TO crm_payment_receipt_guard;
GRANT UPDATE (status, "completedAt", "updatedAt", "resultKind", "resultId", "resultJson")
  ON public."FinancialCommand" TO crm_payment_receipt_guard;
GRANT UPDATE ("receivedAmount", "transactionId", "paymentMethod", status, "receivedAt", "updatedAt")
  ON public."ProjectPayment" TO crm_payment_receipt_guard;
GRANT USAGE ON TYPE public."FinanceCommandStatus" TO crm_payment_receipt_guard;

-- Shared effects for a validated manual or bank receipt. Caller has already
-- performed endpoint-specific replay, project/stage and source checks.
CREATE FUNCTION crm_finance_guard.post_receipt_effects(
  p_jti uuid, p_stage public."ProjectPayment", p_receipt_date timestamp, p_now timestamptz, p_description text
) RETURNS jsonb LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  grant_row crm_finance_guard.operation_grant%ROWTYPE;
  operation jsonb;
  details jsonb;
  bank_receipt boolean;
  actor_id text;
  project_id text;
  stage_id text;
  command_key text;
  amount bigint;
  received bigint;
  planned bigint;
  offsets bigint;
  remainder bigint;
  applied bigint;
  excess bigint;
  category_id text;
  transaction_id text := gen_random_uuid()::text;
  cash_id text := gen_random_uuid()::text;
  credit_id text;
  application_id uuid;
  utc_now timestamp := p_now AT TIME ZONE 'UTC';
  business_date date := (p_receipt_date + interval '10 hours')::date;
  payment_method text;
  description text;
  next_status text;
BEGIN
  SELECT * INTO grant_row FROM crm_finance_guard.operation_grant WHERE jti = p_jti FOR UPDATE;
  IF NOT FOUND OR grant_row.authorized_txid IS DISTINCT FROM txid_current() OR grant_row.consumed_at IS NOT NULL
    OR grant_row.expires_at <= clock_timestamp() THEN RAISE EXCEPTION 'RECEIPT_AUTHORITY_DENIED'; END IF;
  operation := grant_row.authorized_operation;
  details := operation->'details';
  bank_receipt := operation->>'endpoint' = 'bank.confirm-receipt';
  IF NOT bank_receipt AND operation->>'endpoint' <> 'project-payment.record' THEN RAISE EXCEPTION 'RECEIPT_OPERATION_INVALID'; END IF;
  actor_id := grant_row.subject;
  project_id := operation->>'projectId';
  stage_id := details->>'stageId';
  command_key := operation->>'commandKey';
  IF p_stage.id IS DISTINCT FROM stage_id OR p_stage."projectId" IS DISTINCT FROM project_id
    THEN RAISE EXCEPTION 'RECEIPT_STAGE_MISMATCH'; END IF;
  amount := (details->>'amountKopecks')::bigint;
  IF amount <= 0 OR amount > 999999999999999 THEN RAISE EXCEPTION 'RECEIPT_OPERATION_INVALID'; END IF;
  payment_method := CASE WHEN bank_receipt THEN 'bank' ELSE details->>'paymentMethod' END;
  planned := (p_stage."plannedAmount" * 100)::bigint;
  received := (p_stage."receivedAmount" * 100)::bigint;
  SELECT coalesce(sum(CASE WHEN kind = 'OFFSET' THEN "amountKopecks" ELSE -"amountKopecks" END),0)
    INTO offsets FROM public."FinanceCreditMovement" WHERE "targetPaymentId" = stage_id AND "targetType" = 'PAYMENT_STAGE'
      AND kind IN ('OFFSET','RELEASE');
  remainder := planned - received - offsets;
  IF remainder < 0 THEN RAISE EXCEPTION 'RECEIPT_STAGE_BALANCE_INVALID'; END IF;
  applied := least(amount, remainder);
  excess := amount - applied;
  IF NOT bank_receipt AND NOT (details->>'idempotencyKeyProvided')::boolean AND (amount < remainder OR excess > 0)
    THEN RAISE EXCEPTION 'RECEIPT_IDEMPOTENCY_REQUIRED'; END IF;
  next_status := CASE WHEN applied = 0 AND NOT bank_receipt THEN p_stage.status
    WHEN remainder = applied THEN 'paid' ELSE 'partial' END;
  SELECT id INTO category_id FROM public."Category" WHERE type = 'income' AND "isActive" ORDER BY "order", id LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'RECEIPT_CATEGORY_MISSING'; END IF;
  description := coalesce(p_description, CASE p_stage."paymentType"
    WHEN 'prepayment' THEN 'Предоплата клиента' WHEN 'final' THEN 'Финальная оплата клиента'
    WHEN 'other' THEN 'Прочая оплата клиента' ELSE 'Оплата клиента' END);
  INSERT INTO public."FinancialCommand" ("idempotencyKey","commandType","actorId","scopeKind","scopeId","projectId","requestHash","updatedAt")
    VALUES (command_key,'CLIENT_RECEIPT',actor_id,'PROJECT',project_id,project_id,'receipt-grant:' || grant_row.operation_hash,p_now);
  INSERT INTO public."Transaction" (id,"projectId","categoryId","createdBy",date,amount,type,status,description,source,"externalId","paymentMethod","paymentType","updatedAt")
    VALUES (transaction_id,project_id,category_id,actor_id,p_receipt_date,amount::numeric/100,'income','confirmed',description,
      'client_receipt',command_key,payment_method,p_stage."paymentType",utc_now);
  INSERT INTO public."FinanceCashDocument" (id,"transactionId",kind,"projectId","amountKopecks",currency,"businessDate","periodKey","commandKey","createdBy")
    VALUES (cash_id,transaction_id,'CLIENT_RECEIPT',project_id,amount,'RUB',business_date,to_char(business_date,'YYYY-MM'),command_key,actor_id);
  IF excess > 0 THEN
    credit_id := gen_random_uuid()::text;
    INSERT INTO public."FinanceCredit" (id,kind,"projectId","originalKopecks","remainingKopecks",status,"sourceCashDocumentId","commandKey","createdBy","updatedAt")
      VALUES (credit_id,'CLIENT_OVERPAYMENT',project_id,excess,excess,'OPEN',cash_id,command_key,actor_id,utc_now);
  END IF;
  INSERT INTO crm_finance_guard.receipt_application (transaction_id,cash_document_id,project_id,command_key,grant_jti,actor_id,amount_kopecks)
    VALUES (transaction_id,cash_id,project_id,command_key,p_jti,actor_id,amount)
    RETURNING id INTO application_id;
  IF applied > 0 THEN
    INSERT INTO crm_finance_guard.receipt_stage_allocation (application_id,stage_id,amount_kopecks)
      VALUES (application_id,stage_id,applied);
  END IF;
  IF applied > 0 OR bank_receipt THEN
    UPDATE public."ProjectPayment" SET "receivedAmount" = (received + applied)::numeric/100,
      "transactionId" = transaction_id, "paymentMethod" = coalesce(payment_method, p_stage."paymentMethod"),
      status = next_status, "receivedAt" = CASE WHEN next_status <> 'paid' THEN NULL
        WHEN bank_receipt THEN coalesce(p_stage."receivedAt",p_receipt_date) ELSE p_receipt_date END,
      "updatedAt" = utc_now WHERE id = stage_id;
  END IF;
  IF NOT bank_receipt THEN
    INSERT INTO public."AuditLog" (id,"userId","entityType","entityId",action,changes,metadata)
      VALUES (gen_random_uuid()::text,actor_id,'project_payment',stage_id,'record',
        jsonb_build_object('before',jsonb_build_object('receivedAmount',received::numeric/100,'status',p_stage.status),
          'after',jsonb_build_object('receivedAmount',(received+applied)::numeric/100,'status',next_status)),
        jsonb_build_object('transactionId',transaction_id,'cashDocumentId',cash_id,'creditId',credit_id,
          'amount',amount::numeric/100,'appliedKopecks',applied,'creditKopecks',excess,'offsetKopecks',offsets,'grantJti',p_jti));
  END IF;
  UPDATE public."FinancialCommand" SET status = 'POSTED',"completedAt" = p_now,"updatedAt" = p_now,
    "resultKind" = 'CLIENT_RECEIPT',"resultId" = transaction_id,"resultJson" =
      jsonb_build_object('transactionId',transaction_id,'cashDocumentId',cash_id,'creditId',credit_id,'stageId',stage_id,
        'appliedKopecks',CASE WHEN bank_receipt THEN to_jsonb(applied::text) ELSE to_jsonb(applied) END,
        'creditKopecks',CASE WHEN bank_receipt THEN to_jsonb(excess::text) ELSE to_jsonb(excess) END)
    WHERE "idempotencyKey" = command_key;
  PERFORM crm_finance_guard.qualify_and_enqueue_receipt_bonus(project_id,actor_id,
    CASE WHEN bank_receipt THEN command_key ELSE 'project-payment:' || transaction_id END,p_now);
  RETURN jsonb_build_object('stageId',stage_id,'transactionId',transaction_id,'replayed',false,'overpaymentKopecks',excess);
END $$;
ALTER FUNCTION crm_finance_guard.post_receipt_effects(uuid,public."ProjectPayment",timestamp,timestamptz,text)
  OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.post_receipt_effects(uuid,public."ProjectPayment",timestamp,timestamptz,text)
  FROM PUBLIC, crm_finance_runtime, crm_finance_auth_broker;

CREATE FUNCTION crm_finance_guard.post_manual_receipt(p_payload text, p_mac text, p_operation text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
-- Existing period-close and cash-document triggers call public helpers.
-- PUBLIC/runtime CREATE on public is revoked by migration 20261224200000.
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  claims jsonb;
  operation jsonb;
  details jsonb;
  actor_id text;
  project_id text;
  stage_id text;
  command_key text;
  key_prefix text;
  supplied_key boolean;
  amount bigint;
  stage public."ProjectPayment"%ROWTYPE;
  prior public."FinancialCommand"%ROWTYPE;
  legacy public."Transaction"%ROWTYPE;
  now_at timestamptz;
  utc_now timestamp;
  receipt_date timestamp;
  payment_method text;
  old_hash text;
  new_hash text;
  result jsonb;
BEGIN
  claims := crm_finance_guard.authorize_grant(p_payload, p_mac, p_operation);
  operation := p_operation::jsonb;
  details := operation->'details';
  IF operation->>'endpoint' <> 'project-payment.record' OR
    NOT details ?& ARRAY['stageId','amountKopecks','paymentMethod','transactionDate','description','idempotencyKeyProvided']
    OR (SELECT count(*) FROM jsonb_object_keys(details)) <> 6
    OR jsonb_typeof(details->'idempotencyKeyProvided') <> 'boolean'
    OR coalesce(details->>'amountKopecks','') !~ '^[1-9][0-9]{0,14}$'
    OR coalesce(details->>'stageId','') = ''
    OR (details->>'paymentMethod' IS NOT NULL AND details->>'paymentMethod' NOT IN ('cash','bank','card'))
    OR length(coalesce(details->>'description','')) > 2000 THEN
    RAISE EXCEPTION 'RECEIPT_OPERATION_INVALID';
  END IF;
  actor_id := claims->>'sub';
  project_id := operation->>'projectId';
  stage_id := details->>'stageId';
  command_key := operation->>'commandKey';
  key_prefix := 'client-payment:' || stage_id || ':';
  supplied_key := (details->>'idempotencyKeyProvided')::boolean;
  IF left(command_key, length(key_prefix)) <> key_prefix OR
    substr(command_key, length(key_prefix) + 1) !~ '^[A-Za-z0-9_-]{16,128}$' THEN
    RAISE EXCEPTION 'RECEIPT_COMMAND_INVALID';
  END IF;
  amount := (details->>'amountKopecks')::bigint;
  payment_method := details->>'paymentMethod';
  now_at := date_trunc('milliseconds', clock_timestamp());
  utc_now := now_at AT TIME ZONE 'UTC';
  BEGIN
    receipt_date := coalesce((details->>'transactionDate')::timestamptz AT TIME ZONE 'UTC', utc_now);
  EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'RECEIPT_DATE_INVALID';
  END;
  new_hash := 'receipt-grant:' || (claims->>'operationHash');
  old_hash := 'client-receipt:' || stage_id || ':' || amount::text || ':' || coalesce(payment_method, 'null') || ':' ||
    CASE WHEN details->>'transactionDate' IS NULL THEN 'SERVER_NOW'
      ELSE to_char(receipt_date, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END || ':' || coalesce(details->>'description','');

  SELECT * INTO prior FROM public."FinancialCommand" WHERE "idempotencyKey" = command_key FOR UPDATE;
  IF FOUND AND (prior."commandType" <> 'CLIENT_RECEIPT' OR prior."actorId" <> actor_id
    OR prior."projectId" IS DISTINCT FROM project_id OR prior."requestHash" NOT IN (new_hash, old_hash)
    OR prior.status <> 'POSTED') THEN RAISE EXCEPTION 'RECEIPT_COMMAND_CONFLICT'; END IF;
  PERFORM 1 FROM public."Project" WHERE id = project_id AND "deletedAt" IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RECEIPT_PROJECT_MISSING'; END IF;
  SELECT * INTO stage FROM public."ProjectPayment" WHERE id = stage_id AND "projectId" = project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RECEIPT_STAGE_MISMATCH'; END IF;
  IF prior."idempotencyKey" IS NOT NULL THEN
    PERFORM crm_finance_guard.consume_grant((claims->>'jti')::uuid);
    RETURN jsonb_build_object('stageId', stage_id, 'transactionId', prior."resultId", 'replayed', true);
  END IF;
  IF supplied_key THEN
    SELECT * INTO legacy FROM public."Transaction" WHERE source = 'manual' AND "externalId" = command_key LIMIT 1;
    IF FOUND THEN
      IF stage."projectId" IS DISTINCT FROM legacy."projectId" OR stage."transactionId" IS DISTINCT FROM legacy.id
        THEN RAISE EXCEPTION 'RECEIPT_COMMAND_CONFLICT'; END IF;
      PERFORM crm_finance_guard.consume_grant((claims->>'jti')::uuid);
      RETURN jsonb_build_object('stageId', stage_id, 'transactionId', legacy.id, 'replayed', true);
    END IF;
  END IF;
  result := crm_finance_guard.post_receipt_effects((claims->>'jti')::uuid,stage,receipt_date,now_at,details->>'description');
  PERFORM crm_finance_guard.consume_grant((claims->>'jti')::uuid);
  RETURN result - 'overpaymentKopecks';
END $$;
ALTER FUNCTION crm_finance_guard.post_manual_receipt(text,text,text) OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.post_manual_receipt(text,text,text)
  FROM PUBLIC, crm_finance_runtime, crm_finance_auth_broker;
COMMIT;
