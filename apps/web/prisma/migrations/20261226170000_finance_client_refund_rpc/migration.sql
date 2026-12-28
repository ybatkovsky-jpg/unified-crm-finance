-- Private refund posting and typed negative deltas. Existing public refund
-- guards remain active and independently verify approved amounts and evidence.
BEGIN;
GRANT SELECT ON public."Contact", public."ApprovalRequest", public."ProjectPaymentRefund" TO crm_payment_receipt_guard;
GRANT UPDATE (id) ON public."Contact" TO crm_payment_receipt_guard;
GRANT INSERT ON public."FinanceCreditMovement",public."ProjectPaymentRefund" TO crm_payment_receipt_guard;
GRANT UPDATE ("remainingKopecks",status,"updatedAt") ON public."FinanceCredit" TO crm_payment_receipt_guard;
GRANT UPDATE (status,"consumedAt","consumedBy","consumedCommandKey") ON public."ApprovalRequest" TO crm_payment_receipt_guard;

CREATE TABLE crm_finance_guard.refund_application (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id text NOT NULL UNIQUE REFERENCES public."Transaction"(id) ON DELETE RESTRICT,
  cash_document_id text NOT NULL UNIQUE REFERENCES public."FinanceCashDocument"(id) ON DELETE RESTRICT,
  project_id text NOT NULL REFERENCES public."Project"(id) ON DELETE RESTRICT,
  command_key text NOT NULL UNIQUE REFERENCES public."FinancialCommand"("idempotencyKey") ON DELETE RESTRICT,
  grant_jti uuid NOT NULL UNIQUE REFERENCES crm_finance_guard.operation_grant(jti) ON DELETE RESTRICT,
  approval_id text NOT NULL UNIQUE REFERENCES public."ApprovalRequest"(id) ON DELETE RESTRICT,
  actor_id text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  amount_kopecks bigint NOT NULL CHECK (amount_kopecks > 0),
  created_txid bigint NOT NULL DEFAULT txid_current()
);
CREATE INDEX refund_application_txid_idx ON crm_finance_guard.refund_application(created_txid);
CREATE TABLE crm_finance_guard.refund_stage_delta (
  refund_id text PRIMARY KEY REFERENCES public."ProjectPaymentRefund"(id) ON DELETE RESTRICT,
  txid bigint NOT NULL,
  amount_kopecks bigint NOT NULL CHECK (amount_kopecks > 0)
);
ALTER TABLE crm_finance_guard.refund_application OWNER TO crm_payment_receipt_guard;
ALTER TABLE crm_finance_guard.refund_stage_delta OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON crm_finance_guard.refund_application,crm_finance_guard.refund_stage_delta
  FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker;
CREATE TRIGGER refund_application_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON crm_finance_guard.refund_application
  FOR EACH STATEMENT EXECUTE FUNCTION crm_finance_guard.reject_provenance_mutation();
CREATE TRIGGER refund_delta_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON crm_finance_guard.refund_stage_delta
  FOR EACH STATEMENT EXECUTE FUNCTION crm_finance_guard.reject_provenance_mutation();

CREATE FUNCTION crm_finance_guard.validate_refund_application()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE grant_row crm_finance_guard.operation_grant%ROWTYPE;
BEGIN
  SELECT * INTO grant_row FROM crm_finance_guard.operation_grant WHERE jti=NEW.grant_jti FOR UPDATE;
  IF NOT FOUND OR grant_row.authorized_txid IS DISTINCT FROM txid_current()
    OR grant_row.subject IS DISTINCT FROM NEW.actor_id OR grant_row.consumed_at IS NOT NULL
    OR grant_row.expires_at<=clock_timestamp() OR NEW.created_txid<>txid_current()
    OR coalesce(grant_row.authorized_operation->>'endpoint','') NOT IN ('client-refund.credit','client-refund.advance')
    OR grant_row.authorized_operation->>'projectId' IS DISTINCT FROM NEW.project_id
    OR grant_row.authorized_operation->>'commandKey' IS DISTINCT FROM NEW.command_key
    OR grant_row.authorized_operation->'details'->>'approvalId' IS DISTINCT FROM NEW.approval_id
    OR grant_row.authorized_operation->'details'->>'amountKopecks' IS DISTINCT FROM NEW.amount_kopecks::text
    THEN RAISE EXCEPTION 'REFUND_AUTHORITY_DENIED'; END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION crm_finance_guard.validate_refund_application() OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.validate_refund_application() FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker;
CREATE TRIGGER validate_refund_application BEFORE INSERT ON crm_finance_guard.refund_application
  FOR EACH ROW EXECUTE FUNCTION crm_finance_guard.validate_refund_application();

CREATE FUNCTION crm_finance_guard.record_refund_delta()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE expected numeric;
BEGIN
  IF NEW."receivedAmount" >= OLD."receivedAmount" OR NOT EXISTS (
    SELECT 1 FROM crm_finance_guard.refund_application WHERE created_txid = txid_current()
  ) THEN RETURN NEW; END IF;
  SELECT coalesce(sum(r."amountKopecks"),0) INTO expected
  FROM public."ProjectPaymentRefund" r JOIN crm_finance_guard.refund_application a ON a.cash_document_id=r."cashDocumentId"
  LEFT JOIN crm_finance_guard.refund_stage_delta d ON d.refund_id=r.id
  WHERE a.created_txid=txid_current() AND r."targetPaymentId"=NEW.id AND d.refund_id IS NULL;
  IF expected <> (OLD."receivedAmount"-NEW."receivedAmount")*100 THEN RAISE EXCEPTION 'REFUND_STAGE_DELTA_MISMATCH'; END IF;
  INSERT INTO crm_finance_guard.refund_stage_delta(refund_id,txid,amount_kopecks)
    SELECT r.id,txid_current(),r."amountKopecks" FROM public."ProjectPaymentRefund" r
    JOIN crm_finance_guard.refund_application a ON a.cash_document_id=r."cashDocumentId"
    LEFT JOIN crm_finance_guard.refund_stage_delta d ON d.refund_id=r.id
    WHERE a.created_txid=txid_current() AND r."targetPaymentId"=NEW.id AND d.refund_id IS NULL;
  RETURN NEW;
END $$;
CREATE FUNCTION crm_finance_guard.check_refund_commit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM crm_finance_guard.operation_grant
      WHERE jti=NEW.grant_jti AND consumed_txid=txid_current() AND subject=NEW.actor_id)
    OR NOT EXISTS (SELECT 1 FROM public."ApprovalRequest" WHERE id=NEW.approval_id AND status='consumed'
      AND "consumedCommandKey"=NEW.command_key AND "consumedBy"=NEW.actor_id)
    OR NOT EXISTS (SELECT 1 FROM public."FinancialCommand" WHERE "idempotencyKey"=NEW.command_key
      AND "commandType"='CLIENT_REFUND' AND status='POSTED' AND "actorId"=NEW.actor_id
      AND "resultJson"->>'transactionId'=NEW.transaction_id AND "resultJson"->>'cashDocumentId'=NEW.cash_document_id)
    OR NOT EXISTS (SELECT 1 FROM public."FinanceCashDocument" WHERE id=NEW.cash_document_id
      AND "transactionId"=NEW.transaction_id AND kind='CLIENT_REFUND' AND "amountKopecks"=NEW.amount_kopecks
      AND "projectId"=NEW.project_id AND "commandKey"=NEW.command_key AND "createdBy"=NEW.actor_id)
    THEN RAISE EXCEPTION 'REFUND_COMMIT_INCOMPLETE'; END IF;
  IF EXISTS (SELECT 1 FROM public."ProjectPaymentRefund" r LEFT JOIN crm_finance_guard.refund_stage_delta d ON d.refund_id=r.id
    WHERE r."cashDocumentId"=NEW.cash_document_id AND (d.refund_id IS NULL OR d.txid<>txid_current() OR d.amount_kopecks<>r."amountKopecks"))
    THEN RAISE EXCEPTION 'REFUND_STAGE_DELTA_MISMATCH'; END IF;
  RETURN NULL;
END $$;
ALTER FUNCTION crm_finance_guard.record_refund_delta() OWNER TO crm_payment_receipt_guard;
ALTER FUNCTION crm_finance_guard.check_refund_commit() OWNER TO crm_payment_receipt_guard;
CREATE TRIGGER refund_stage_delta AFTER UPDATE OF "receivedAmount" ON public."ProjectPayment"
  FOR EACH ROW EXECUTE FUNCTION crm_finance_guard.record_refund_delta();
CREATE CONSTRAINT TRIGGER refund_application_commit AFTER INSERT ON crm_finance_guard.refund_application
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION crm_finance_guard.check_refund_commit();
REVOKE ALL ON FUNCTION crm_finance_guard.record_refund_delta(),crm_finance_guard.check_refund_commit()
  FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker;

CREATE FUNCTION crm_finance_guard.refund_numeric_allocations(p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE result jsonb;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rows) r WHERE jsonb_typeof(r) <> 'object'
      OR NOT r ?& ARRAY['stageId','amountKopecks'] OR (SELECT count(*) FROM jsonb_object_keys(r))<>2
      OR coalesce(r->>'stageId','')='' OR coalesce(r->>'amountKopecks','') !~ '^[1-9][0-9]{0,14}$'
  ) THEN RAISE EXCEPTION 'REFUND_OPERATION_INVALID'; END IF;
  IF jsonb_array_length(p_rows) <> (SELECT count(DISTINCT r->>'stageId') FROM jsonb_array_elements(p_rows) r)
    THEN RAISE EXCEPTION 'REFUND_OPERATION_INVALID'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('stageId',r->>'stageId','amountKopecks',(r->>'amountKopecks')::bigint) ORDER BY n),'[]'::jsonb)
    INTO result FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS rows(r,n);
  RETURN result;
END $$;
ALTER FUNCTION crm_finance_guard.refund_numeric_allocations(jsonb) OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.refund_numeric_allocations(jsonb) FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker;

CREATE FUNCTION crm_finance_guard.post_client_refund(p_payload text,p_mac text,p_operation text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  claims jsonb; operation jsonb; details jsonb; binding jsonb;
  v2 boolean; actor_id text; project_id text; command_key text; key_prefix text; approval_id text; credit_id text;
  description text; amount bigint; credit_refund bigint; releases jsonb := '[]'::jsonb; direct_refunds jsonb := '[]'::jsonb;
  release_sum bigint; direct_sum bigint; stage_id text; row_plan jsonb; contact_id text;
  approval public."ApprovalRequest"%ROWTYPE; credit public."FinanceCredit"%ROWTYPE; stage public."ProjectPayment"%ROWTYPE;
  prior public."FinancialCommand"%ROWTYPE; old_hash text; new_hash text; category_id text;
  remaining bigint; next_received bigint; covered bigint; net bigint; direct_amount bigint; next_status text;
  transaction_id text := gen_random_uuid()::text; cash_id text := gen_random_uuid()::text;
  movement_id text; row_id text; release_ids jsonb := '[]'::jsonb; direct_ids jsonb := '[]'::jsonb;
  now_at timestamptz; utc_now timestamp; business_date date; period_key text; result jsonb;
BEGIN
  claims := crm_finance_guard.authorize_grant(p_payload,p_mac,p_operation);
  operation := p_operation::jsonb; details := operation->'details';
  v2 := operation->>'endpoint'='client-refund.advance';
  IF NOT v2 AND operation->>'endpoint' <> 'client-refund.credit' THEN RAISE EXCEPTION 'REFUND_OPERATION_INVALID'; END IF;
  IF coalesce(details->>'amountKopecks','') !~ '^[1-9][0-9]{0,14}$' OR coalesce(details->>'approvalId','')=''
    THEN RAISE EXCEPTION 'REFUND_OPERATION_INVALID'; END IF;
  actor_id := claims->>'sub'; project_id := operation->>'projectId'; command_key := operation->>'commandKey';
  approval_id := details->>'approvalId'; credit_id := details->>'creditId';
  amount := (details->>'amountKopecks')::bigint;
  description := coalesce(details->>'description','Возврат клиентской переплаты');
  IF v2 THEN
    IF coalesce(details->>'creditRefundKopecks','') !~ '^(0|[1-9][0-9]{0,14})$' THEN RAISE EXCEPTION 'REFUND_OPERATION_INVALID'; END IF;
    credit_refund := (details->>'creditRefundKopecks')::bigint;
    releases := crm_finance_guard.refund_numeric_allocations(details->'releases');
    direct_refunds := crm_finance_guard.refund_numeric_allocations(details->'directRefunds');
  ELSE credit_refund := amount;
  END IF;
  SELECT coalesce(sum((r->>'amountKopecks')::bigint),0) INTO release_sum FROM jsonb_array_elements(releases) r;
  SELECT coalesce(sum((r->>'amountKopecks')::bigint),0) INTO direct_sum FROM jsonb_array_elements(direct_refunds) r;
  IF credit_refund+direct_sum<>amount OR release_sum>credit_refund OR
    (credit_refund>0 AND coalesce(credit_id,'')='') OR (credit_refund=0 AND credit_id IS NOT NULL)
    THEN RAISE EXCEPTION 'REFUND_OPERATION_INVALID'; END IF;
  key_prefix := CASE WHEN credit_refund>0 THEN 'client-refund:'||credit_id||':' ELSE 'client-refund-advance:'||project_id||':' END;
  IF left(command_key,length(key_prefix))<>key_prefix OR substr(command_key,length(key_prefix)+1) !~ '^[A-Za-z0-9_-]{16,128}$'
    THEN RAISE EXCEPTION 'REFUND_COMMAND_INVALID'; END IF;
  new_hash := 'receipt-grant:' || (claims->>'operationHash');
  SELECT * INTO prior FROM public."FinancialCommand" WHERE "idempotencyKey"=command_key FOR UPDATE;
  SELECT "contactId" INTO contact_id FROM public."Project" WHERE id=project_id AND "deletedAt" IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RECEIPT_PROJECT_MISSING'; END IF;
  SELECT * INTO approval FROM public."ApprovalRequest" WHERE id=approval_id;
  IF NOT FOUND OR approval.type<>'client_refund' OR approval."projectId" IS DISTINCT FROM project_id
    OR approval."entityId"<>project_id OR approval."counterpartyId" IS NOT NULL OR approval.amount*100<>amount
    THEN RAISE EXCEPTION 'REFUND_APPROVAL_MISMATCH'; END IF;
  binding := approval.binding;
  IF NOT public.finance_client_refund_binding_valid(binding,project_id,amount::numeric/100)
    OR (coalesce(binding->>'version','1')='2') IS DISTINCT FROM v2
    OR binding->>'creditId' IS DISTINCT FROM credit_id OR binding->>'description' IS DISTINCT FROM description
    OR approval."paymentFingerprint" IS DISTINCT FROM crm_finance_guard.refund_binding_fingerprint(binding)
    OR (v2 AND ((binding->>'creditRefundKopecks')::bigint<>credit_refund
      OR binding->'releases' IS DISTINCT FROM releases OR binding->'directRefunds' IS DISTINCT FROM direct_refunds))
    THEN RAISE EXCEPTION 'REFUND_APPROVAL_MISMATCH'; END IF;
  old_hash := crm_finance_guard.refund_request_hash(binding,approval_id);
  IF prior."idempotencyKey" IS NOT NULL THEN
    IF prior."commandType"<>'CLIENT_REFUND' OR prior."actorId"<>actor_id OR prior."projectId" IS DISTINCT FROM project_id
      OR prior.status<>'POSTED' OR (prior."requestHash" NOT IN (new_hash,old_hash)
        AND (v2 OR prior."requestHash"<>'client-refund:'||credit_id||':'||amount::text||':'||description||':'||approval_id))
      THEN RAISE EXCEPTION 'REFUND_COMMAND_CONFLICT'; END IF;
    PERFORM crm_finance_guard.consume_grant((claims->>'jti')::uuid);
    result := prior."resultJson" || jsonb_build_object('replay',true,'amountKopecks',amount::text,'approvalId',approval_id,
      'movementId',CASE WHEN v2 THEN prior."resultJson"->>'refundMovementId'
        ELSE coalesce(prior."resultJson"->>'movementId',prior."resultId") END);
    IF v2 THEN
      result := result || jsonb_build_object('releaseMovementIds',coalesce(prior."resultJson"->'releaseMovementIds','[]'::jsonb),
        'directRefundIds',coalesce(prior."resultJson"->'directRefundIds','[]'::jsonb));
    END IF;
    RETURN result;
  END IF;
  FOR stage_id IN SELECT DISTINCT r->>'stageId' FROM jsonb_array_elements(releases||direct_refunds) r ORDER BY 1 LOOP
    SELECT * INTO stage FROM public."ProjectPayment" WHERE id=stage_id AND "projectId"=project_id FOR UPDATE;
    IF NOT FOUND OR stage."receivedAmount"<0 OR stage."receivedAmount">stage."plannedAmount"
      THEN RAISE EXCEPTION 'REFUND_STAGE_INVALID'; END IF;
    SELECT coalesce(sum((r->>'amountKopecks')::bigint),0) INTO direct_amount FROM jsonb_array_elements(direct_refunds) r WHERE r->>'stageId'=stage_id;
    IF direct_amount>stage."receivedAmount"*100 THEN RAISE EXCEPTION 'REFUND_STAGE_BALANCE'; END IF;
  END LOOP;
  IF credit_refund>0 THEN
    SELECT * INTO credit FROM public."FinanceCredit" WHERE id=credit_id FOR UPDATE;
    IF NOT FOUND OR credit.kind<>'CLIENT_OVERPAYMENT' OR credit."projectId"<>project_id OR credit."counterpartyId" IS NOT NULL
      OR credit."sourceCashDocumentId" IS DISTINCT FROM binding->>'sourceCashDocumentId'
      OR (NOT v2 AND credit.status='CLOSED') OR release_sum<>greatest(0,credit_refund-credit."remainingKopecks")
      THEN RAISE EXCEPTION 'REFUND_CREDIT_BALANCE'; END IF;
    FOR row_plan IN SELECT value FROM jsonb_array_elements(releases) LOOP
      SELECT coalesce(sum(CASE WHEN kind='OFFSET' THEN "amountKopecks" ELSE -"amountKopecks" END),0) INTO net
        FROM public."FinanceCreditMovement" WHERE "creditId"=credit_id AND "targetPaymentId"=row_plan->>'stageId'
          AND "targetType"='PAYMENT_STAGE' AND kind IN ('OFFSET','RELEASE');
      IF (row_plan->>'amountKopecks')::bigint>net THEN RAISE EXCEPTION 'REFUND_CREDIT_BALANCE'; END IF;
    END LOOP;
    remaining := credit."remainingKopecks"+release_sum-credit_refund;
    IF remaining<0 OR remaining>credit."originalKopecks" THEN RAISE EXCEPTION 'REFUND_CREDIT_BALANCE'; END IF;
  END IF;
  PERFORM 1 FROM public."Contact" WHERE id=contact_id AND "deletedAt" IS NULL FOR UPDATE;
  IF NOT FOUND OR NOT public.finance_client_refund_recipient_valid(project_id,binding->'recipient')
    THEN RAISE EXCEPTION 'REFUND_APPROVAL_MISMATCH'; END IF;
  SELECT * INTO approval FROM public."ApprovalRequest" WHERE id=approval_id FOR UPDATE;
  IF NOT FOUND OR approval.status<>'approved' OR approval."consumedAt" IS NOT NULL OR approval.binding IS DISTINCT FROM binding
    OR approval."paymentFingerprint" IS DISTINCT FROM crm_finance_guard.refund_binding_fingerprint(binding)
    OR approval."requestedBy" IS NULL OR approval."decidedBy" IS NULL OR approval."requestedBy"=approval."decidedBy"
    OR approval."decidedBy"=actor_id OR NOT EXISTS (SELECT 1 FROM public."User" u
      JOIN public."UserRole" ur ON ur."userId"=u.id JOIN public."Role" r ON r.id=ur."roleId"
      WHERE u.id=approval."decidedBy" AND u."isActive" AND u."deletedAt" IS NULL AND r.code='director')
    THEN RAISE EXCEPTION 'REFUND_APPROVAL_DENIED'; END IF;
  SELECT id INTO category_id FROM public."Category" WHERE name='Возврат клиенту' AND type='expense' AND "isActive" ORDER BY id LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'REFUND_CATEGORY_MISSING'; END IF;
  now_at := date_trunc('milliseconds',clock_timestamp()); utc_now := now_at AT TIME ZONE 'UTC';
  business_date := (utc_now+interval '10 hours')::date; period_key := to_char(business_date,'YYYY-MM');
  INSERT INTO public."FinancialCommand" ("idempotencyKey","commandType","actorId","scopeKind","scopeId","projectId","requestHash","updatedAt")
    VALUES(command_key,'CLIENT_REFUND',actor_id,'PROJECT',project_id,project_id,new_hash,now_at);
  INSERT INTO public."Transaction" (id,"projectId","categoryId","createdBy",date,amount,type,status,source,"externalId",description,"updatedAt")
    VALUES(transaction_id,project_id,category_id,actor_id,utc_now,amount::numeric/100,'expense','confirmed','client_refund',command_key,description,utc_now);
  INSERT INTO public."FinanceCashDocument" (id,"transactionId",kind,"projectId","amountKopecks",currency,"businessDate","periodKey","commandKey","createdBy")
    VALUES(cash_id,transaction_id,'CLIENT_REFUND',project_id,amount,'RUB',business_date,period_key,command_key,actor_id);
  INSERT INTO crm_finance_guard.refund_application(transaction_id,cash_document_id,project_id,command_key,grant_jti,approval_id,actor_id,amount_kopecks)
    VALUES(transaction_id,cash_id,project_id,command_key,(claims->>'jti')::uuid,approval_id,actor_id,amount);
  FOR row_plan IN SELECT value FROM jsonb_array_elements(releases) LOOP
    row_id := gen_random_uuid()::text; release_ids := release_ids||to_jsonb(row_id);
    INSERT INTO public."FinanceCreditMovement" (id,"creditId",kind,"amountKopecks","targetType","targetPaymentId","businessDate","periodKey","commandKey","createdBy")
      VALUES(row_id,credit_id,'RELEASE',(row_plan->>'amountKopecks')::bigint,'PAYMENT_STAGE',row_plan->>'stageId',business_date,period_key,command_key,actor_id);
  END LOOP;
  IF credit_refund>0 THEN
    movement_id := gen_random_uuid()::text;
    INSERT INTO public."FinanceCreditMovement" (id,"creditId",kind,"amountKopecks","cashDocumentId","businessDate","periodKey","commandKey","createdBy")
      VALUES(movement_id,credit_id,'REFUND',credit_refund,cash_id,business_date,period_key,command_key,actor_id);
  END IF;
  FOR row_plan IN SELECT value FROM jsonb_array_elements(direct_refunds) LOOP
    row_id := gen_random_uuid()::text; direct_ids := direct_ids||to_jsonb(row_id);
    INSERT INTO public."ProjectPaymentRefund" (id,"cashDocumentId","targetPaymentId","projectId","amountKopecks","businessDate","periodKey","commandKey","createdBy")
      VALUES(row_id,cash_id,row_plan->>'stageId',project_id,(row_plan->>'amountKopecks')::bigint,business_date,period_key,command_key,actor_id);
  END LOOP;
  IF credit_refund>0 THEN
    UPDATE public."FinanceCredit" SET "remainingKopecks"=remaining,
      status=CASE WHEN remaining=credit."originalKopecks" THEN 'OPEN' WHEN remaining=0 THEN 'CLOSED' ELSE 'PARTIAL' END,
      "updatedAt"=utc_now WHERE id=credit_id;
  END IF;
  FOR stage_id IN SELECT DISTINCT r->>'stageId' FROM jsonb_array_elements(releases||direct_refunds) r ORDER BY 1 LOOP
    SELECT * INTO stage FROM public."ProjectPayment" WHERE id=stage_id;
    SELECT coalesce(sum((r->>'amountKopecks')::bigint),0) INTO direct_amount FROM jsonb_array_elements(direct_refunds) r WHERE r->>'stageId'=stage_id;
    SELECT coalesce(sum(CASE WHEN kind='OFFSET' THEN "amountKopecks" ELSE -"amountKopecks" END),0) INTO net
      FROM public."FinanceCreditMovement" WHERE "targetPaymentId"=stage_id AND "targetType"='PAYMENT_STAGE' AND kind IN ('OFFSET','RELEASE');
    next_received := (stage."receivedAmount"*100)::bigint-direct_amount; covered := next_received+net;
    next_status := CASE WHEN covered>=stage."plannedAmount"*100 THEN 'paid' WHEN covered>0 THEN 'partial' ELSE 'planned' END;
    UPDATE public."ProjectPayment" SET "receivedAmount"=next_received::numeric/100,status=next_status,
      "receivedAt"=CASE WHEN next_status='paid' THEN coalesce(stage."receivedAt",utc_now) ELSE NULL END,
      "updatedAt"=utc_now WHERE id=stage_id;
  END LOOP;
  UPDATE public."ApprovalRequest" SET status='consumed',"consumedAt"=now_at,"consumedBy"=actor_id,"consumedCommandKey"=command_key
    WHERE id=approval_id AND status='approved' AND "consumedAt" IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'REFUND_APPROVAL_DENIED'; END IF;
  result := jsonb_build_object('transactionId',transaction_id,'cashDocumentId',cash_id,'creditId',credit_id,
    'amountKopecks',amount,'creditRemainingKopecks',remaining::text,'approvalId',approval_id);
  IF v2 THEN result := result||jsonb_build_object('refundMovementId',movement_id,'releaseMovementIds',release_ids,'directRefundIds',direct_ids);
  ELSE result := result||jsonb_build_object('movementId',movement_id); END IF;
  UPDATE public."FinancialCommand" SET status='POSTED',"completedAt"=now_at,"updatedAt"=now_at,"resultKind"='CLIENT_REFUND',
    "resultId"=CASE WHEN v2 THEN transaction_id ELSE movement_id END,"resultJson"=result WHERE "idempotencyKey"=command_key;
  INSERT INTO public."AuditLog" (id,"userId","entityType","entityId",action,changes,metadata)
    VALUES(gen_random_uuid()::text,actor_id,'finance_credit',coalesce(credit_id,project_id),
      CASE WHEN v2 THEN 'client_advance_refund' ELSE 'client_refund' END,
      CASE WHEN v2 THEN '{}'::jsonb ELSE jsonb_build_object('before',jsonb_build_object('remainingKopecks',credit."remainingKopecks"::text),
        'after',jsonb_build_object('remainingKopecks',remaining::text)) END,
      result||jsonb_build_object('commandKey',command_key,'description',description,'grantJti',claims->>'jti'));
  PERFORM crm_finance_guard.consume_grant((claims->>'jti')::uuid);
  RETURN result||jsonb_build_object('replay',false,'amountKopecks',amount::text,'movementId',movement_id);
END $$;
ALTER FUNCTION crm_finance_guard.post_client_refund(text,text,text) OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.post_client_refund(text,text,text) FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker;
COMMIT;
