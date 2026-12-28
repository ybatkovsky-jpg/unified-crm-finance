-- FIN-D.3A-REMEDIATION-01 (R01/R02): strengthen commit-time reconciliation.
-- Migrations 141/142 remain unchanged. Only the deferred reconciliation body changes.
BEGIN;

CREATE OR REPLACE FUNCTION public.crm_claim_settlement_execution_reconcile(p_settlement_id text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  s public."ClaimSettlement"%ROWTYPE;
  c public."ClaimCase"%ROWTYPE;
  cmd public."FinancialCommand"%ROWTYPE;
  a crm_finance_guard.claim_settlement_authority%ROWTYPE;
  v_expected_hash text;
  v_line_count bigint;
  v_effect_count bigint;
  v_effect_ids text[];
  v_rev_ids text[];
  v_event public."ClaimEvent"%ROWTYPE;
  v_count bigint;
BEGIN
  SELECT * INTO s FROM public."ClaimSettlement" WHERE id=p_settlement_id;
  IF NOT FOUND OR s.status<>'EXECUTED' THEN RETURN; END IF;
  SELECT * INTO c FROM public."ClaimCase" WHERE id=s."claimId";
  IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_EXECUTION_CLAIM_MISSING' USING ERRCODE='23514'; END IF;
  SELECT * INTO a FROM crm_finance_guard.claim_settlement_authority WHERE settlement_id=s.id;
  IF NOT FOUND OR a.created_txid<>txid_current() OR a.grant_consumed_txid<>txid_current() THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_AUTHORITY_MISSING' USING ERRCODE='23514';
  END IF;
  IF a.claim_id<>s."claimId" OR a.project_id<>c."projectId" OR a.command_key<>s."executionCommandKey"
     OR a.actor_id<>s."executedBy" OR a.snapshot_hash<>s."requestHash" OR a.expected_version<>s.version-1 THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_AUTHORITY_MISMATCH' USING ERRCODE='23514';
  END IF;
  v_expected_hash := encode(public.digest(convert_to('CLAIM_SETTLEMENT_EXECUTE|'||s."claimId"||'|'||s.id||'|'||a.expected_version::text||'|'||to_char(a.business_date,'YYYY-MM-DD')||'|'||s."requestHash",'UTF8'),'sha256'),'hex');
  IF a.request_hash<>v_expected_hash THEN RAISE EXCEPTION 'CLAIM_EXECUTION_HASH_MISMATCH' USING ERRCODE='23514'; END IF;
  SELECT * INTO cmd FROM public."FinancialCommand" WHERE "idempotencyKey"=s."executionCommandKey";
  IF NOT FOUND OR cmd.status<>'POSTED' OR cmd."commandType"<>'CLAIM_SETTLEMENT_EXECUTE'
     OR cmd."actorId"<>s."executedBy" OR cmd."projectId"<>c."projectId"
     OR cmd."scopeKind"<>'PROJECT' OR cmd."scopeId"<>s.id
     OR cmd."requestHash"<>v_expected_hash OR cmd."resultKind"<>'CLAIM_SETTLEMENT_EXECUTION'
     OR cmd."resultId"<>s.id THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_COMMAND_INVALID' USING ERRCODE='23514';
  END IF;
  IF c."settlementStatus"<>'SETTLED' OR c."operationStatus"='CLOSED' THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_CLAIM_STATE' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM public."ClaimLine" WHERE "claimId"=s."claimId" AND status NOT IN ('EXECUTED','CANCELLED')) THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_LINES_INCOMPLETE' USING ERRCODE='23514';
  END IF;
  -- R02 containment: D.3A executes the full claim settlement only. Every non-cancelled
  -- ClaimLine must belong to this settlement and be covered by an effect; partial or
  -- second settlement execution is out of scope until FIN-D.3B.
  IF (SELECT count(*) FROM public."ClaimLine" WHERE "claimId"=s."claimId" AND status<>'CANCELLED')
       <> (SELECT count(*) FROM public."ClaimSettlementLine" WHERE "settlementId"=s.id)
     OR EXISTS (
       SELECT 1 FROM public."ClaimLine" l
       WHERE l."claimId"=s."claimId" AND l.status<>'CANCELLED'
         AND NOT EXISTS (SELECT 1 FROM public."ClaimSettlementLine" sl WHERE sl."settlementId"=s.id AND sl."claimLineId"=l.id)
     ) THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_OBLIGATIONS_INCOMPLETE' USING ERRCODE='23514';
  END IF;
  SELECT * INTO v_event FROM public."ClaimEvent" WHERE "claimId"=s."claimId" AND "claimVersion"=c.version AND "eventType"='SETTLEMENT_EXECUTED';
  IF NOT FOUND OR v_event."actorId"<>s."executedBy" OR v_event.payload->>'settlementId'<>s.id OR v_event.payload->>'commandKey'<>s."executionCommandKey" THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_EVENT_INVALID' USING ERRCODE='23514';
  END IF;

  SELECT count(*) INTO v_line_count FROM public."ClaimSettlementLine" WHERE "settlementId"=s.id;
  SELECT count(*) INTO v_effect_count FROM public."ClaimFinancialEffect" WHERE "settlementId"=s.id;
  IF v_line_count=0 OR v_effect_count<>v_line_count THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_EFFECT_COUNT' USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."ClaimSettlementLine" sl
    WHERE sl."settlementId"=s.id AND (
      sl."lineKind"<>'REVENUE_CORRECTION' OR sl."amountKopecks"<=0
      OR (SELECT count(*) FROM public."ClaimFinancialEffect" f
          WHERE f."settlementLineId"=sl.id AND f."settlementId"=s.id AND f."claimId"=s."claimId"
            AND f."claimLineId"=sl."claimLineId" AND f.kind='REVENUE_CORRECTION'
            AND f."amountKopecks"=sl."amountKopecks" AND f."commandKey"=s."executionCommandKey"
            AND f."businessDate"=a.business_date AND f."periodKey"::text=to_char(a.business_date,'YYYY-MM')) <> 1
    )
  ) THEN RAISE EXCEPTION 'CLAIM_EXECUTION_EFFECTS_MISMATCH' USING ERRCODE='23514'; END IF;
  IF EXISTS (
    SELECT 1 FROM public."ClaimFinancialEffect" f
    WHERE f."settlementId"=s.id AND NOT EXISTS (
      SELECT 1 FROM public."ClaimSettlementLine" sl WHERE sl.id=f."settlementLineId" AND sl."settlementId"=s.id AND sl."claimLineId"=f."claimLineId"
    )
  ) THEN RAISE EXCEPTION 'CLAIM_EXECUTION_EFFECT_ORPHAN' USING ERRCODE='23514'; END IF;
  IF EXISTS (
    SELECT 1 FROM public."ClaimSettlementLine" sl
    JOIN public."ClaimFinancialEffect" f ON f."settlementLineId"=sl.id AND f."settlementId"=s.id
    LEFT JOIN public."RevenueRecognition" r ON r.id=f."revenueRecognitionId"
    WHERE sl."settlementId"=s.id AND (
      r.id IS NULL OR r."entryType"<>'CORRECTION' OR r."amountKopecks"<>-sl."amountKopecks"
      OR r."correctionOfId" IS DISTINCT FROM (sl.binding->>'originalRevenueRecognitionId')
      OR r."claimSettlementLineId"<>sl.id OR r."projectId"<>c."projectId"
      OR r."commandKey"<>s."executionCommandKey"
      OR r."businessDate"<>a.business_date OR r."periodKey"::text<>to_char(a.business_date,'YYYY-MM')
    )
  ) THEN RAISE EXCEPTION 'CLAIM_EXECUTION_CORRECTION_MISMATCH' USING ERRCODE='23514'; END IF;
  IF (SELECT count(*) FROM public."RevenueRecognition" WHERE "commandKey"=s."executionCommandKey" AND "entryType"='CORRECTION') <> v_line_count THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_CORRECTION_COUNT' USING ERRCODE='23514';
  END IF;

  IF cmd."resultJson"->>'settlementId' IS DISTINCT FROM s.id
     OR cmd."resultJson"->>'claimId' IS DISTINCT FROM s."claimId"
     OR cmd."resultJson"->>'commandKey' IS DISTINCT FROM s."executionCommandKey"
     OR cmd."resultJson"->>'executedBy' IS DISTINCT FROM s."executedBy"
     OR cmd."resultJson"->>'requestHash' IS DISTINCT FROM v_expected_hash
     OR cmd."resultJson"->>'businessDate' IS DISTINCT FROM to_char(a.business_date,'YYYY-MM-DD') THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_RESULT_JSON' USING ERRCODE='23514';
  END IF;
  SELECT coalesce(array_agg(id::text ORDER BY id::text),'{}'::text[]),
         coalesce(array_agg("revenueRecognitionId" ORDER BY "revenueRecognitionId"),'{}'::text[])
    INTO v_effect_ids, v_rev_ids
    FROM public."ClaimFinancialEffect"
    WHERE "settlementId"=s.id AND "commandKey"=s."executionCommandKey";
  IF (SELECT coalesce(array_agg(value ORDER BY value),'{}'::text[]) FROM jsonb_array_elements_text(coalesce(cmd."resultJson"->'effectIds','[]'::jsonb))) IS DISTINCT FROM v_effect_ids
     OR (SELECT coalesce(array_agg(value ORDER BY value),'{}'::text[]) FROM jsonb_array_elements_text(coalesce(cmd."resultJson"->'revenueCorrectionIds','[]'::jsonb))) IS DISTINCT FROM v_rev_ids THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_RESULT_IDS' USING ERRCODE='23514';
  END IF;

  -- R01: exactly one AuditLog event for this operation, with matching operation identity and payload.
  SELECT count(*) INTO v_count FROM public."AuditLog"
    WHERE "entityType"='claim_settlement' AND "entityId"=s.id AND action='claim_settlement_executed';
  IF v_count<>1 THEN RAISE EXCEPTION 'CLAIM_EXECUTION_AUDIT_COUNT' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public."AuditLog" al
    WHERE al."entityType"='claim_settlement' AND al."entityId"=s.id AND al.action='claim_settlement_executed'
      AND al."userId"=s."executedBy"
      AND al.metadata->>'claimId'=s."claimId"
      AND al.metadata->>'projectId'=c."projectId"
      AND al.metadata->>'commandKey'=s."executionCommandKey"
      AND al.metadata->>'requestHash'=v_expected_hash
      AND al.metadata->>'businessDate'=to_char(a.business_date,'YYYY-MM-DD')
      AND al.metadata->>'expectedVersion'=a.expected_version::text
      AND al.changes->'before'->>'status'='APPROVED'
      AND al.changes->'before'->>'version'='2'
      AND al.changes->'after'->>'status'='EXECUTED'
      AND al.changes->'after'->>'version'='3'
      AND al.changes->'after'->>'claimSettlementStatus'='SETTLED'
      AND (SELECT coalesce(array_agg(value ORDER BY value),'{}'::text[])
             FROM jsonb_array_elements_text(coalesce(al.changes->'after'->'effectIds','[]'::jsonb))) = v_effect_ids
  ) THEN RAISE EXCEPTION 'CLAIM_EXECUTION_AUDIT_INVALID' USING ERRCODE='23514'; END IF;

  -- R01: exactly one mandatory FinanceOutbox event for this operation, with matching payload.
  SELECT count(*) INTO v_count FROM public."FinanceOutbox"
    WHERE topic='CLAIM_SETTLEMENT_EXECUTED' AND payload->>'settlementId'=s.id;
  IF v_count<>1 THEN RAISE EXCEPTION 'CLAIM_EXECUTION_OUTBOX_COUNT' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public."FinanceOutbox" ob
    WHERE ob.topic='CLAIM_SETTLEMENT_EXECUTED' AND ob."dedupeKey"='claim-settlement-executed:'||s.id
      AND ob.payload->>'settlementId'=s.id
      AND ob.payload->>'claimId'=s."claimId"
      AND ob.payload->>'projectId'=c."projectId"
      AND ob.payload->>'commandKey'=s."executionCommandKey"
      AND ob.payload->>'requestHash'=v_expected_hash
      AND ob.payload->>'executedBy'=s."executedBy"
      AND ob.payload->>'businessDate'=to_char(a.business_date,'YYYY-MM-DD')
      AND (SELECT coalesce(array_agg(value ORDER BY value),'{}'::text[])
             FROM jsonb_array_elements_text(coalesce(ob.payload->'effectIds','[]'::jsonb))) = v_effect_ids
      AND (SELECT coalesce(array_agg(value ORDER BY value),'{}'::text[])
             FROM jsonb_array_elements_text(coalesce(ob.payload->'revenueCorrectionIds','[]'::jsonb))) = v_rev_ids
  ) THEN RAISE EXCEPTION 'CLAIM_EXECUTION_OUTBOX_INVALID' USING ERRCODE='23514'; END IF;
END $$;

REVOKE ALL ON FUNCTION public.crm_claim_settlement_execution_reconcile(text)
  FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker,crm_trusted_session_issuer,
       crm_payment_receipt_guard,crm_identity_guard,crm_governance_guard,crm_governance_svc;

COMMIT;
