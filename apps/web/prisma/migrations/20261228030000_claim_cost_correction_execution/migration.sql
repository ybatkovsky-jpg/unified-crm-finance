-- FIN-D.3B-01 mixed revenue and cost correction execution; preserve signed authority and immutable historical rows.
BEGIN;

CREATE OR REPLACE FUNCTION crm_finance_guard.authorize_claim_settlement_execution(
  p_payload text, p_mac text, p_operation text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  claims jsonb;
  operation jsonb;
  details jsonb;
  registered crm_finance_guard.operation_grant%ROWTYPE;
  v_command public."FinancialCommand"%ROWTYPE;
  project public."Project"%ROWTYPE;
  claim public."ClaimCase"%ROWTYPE;
  settlement public."ClaimSettlement"%ROWTYPE;
  v_jti uuid;
  v_claim_id text;
  v_settlement_id text;
  v_project_id text;
  v_expected integer;
  v_business_date date;
  v_snapshot text;
  v_command_key text;
  v_request_hash text;
  v_authority_id uuid;
BEGIN
  claims := crm_finance_guard.verify_payload_for(p_payload, p_mac, 'claim_settlement_execute_rpc');
  v_jti := (claims->>'jti')::uuid;

  IF p_operation IS NULL OR length(p_operation) > 65536 OR
     encode(public.digest(convert_to(p_operation, 'UTF8'), 'sha256'), 'hex') IS DISTINCT FROM claims->>'operationHash' THEN
    RAISE EXCEPTION 'GRANT_OPERATION_MISMATCH';
  END IF;

  SELECT * INTO registered FROM crm_finance_guard.operation_grant
    WHERE jti = v_jti FOR UPDATE;
  IF NOT FOUND OR registered.payload_hash IS DISTINCT FROM public.digest(p_payload, 'sha256') THEN
    RAISE EXCEPTION 'GRANT_UNREGISTERED';
  END IF;
  IF registered.consumed_at IS NOT NULL THEN RAISE EXCEPTION 'GRANT_ALREADY_CONSUMED'; END IF;

  BEGIN
    operation := p_operation::jsonb;
    IF jsonb_typeof(operation) <> 'object' OR (SELECT count(*) FROM jsonb_object_keys(operation)) <> 4
       OR NOT operation ?& ARRAY['endpoint','projectId','commandKey','details']
       OR jsonb_typeof(operation->'details') <> 'object' THEN
      RAISE EXCEPTION 'GRANT_OPERATION_INVALID';
    END IF;
    v_project_id := operation->>'projectId';
    v_command_key := operation->>'commandKey';
    details := operation->'details';
    IF coalesce(operation->>'endpoint','') <> 'claim-settlement.execute'
       OR coalesce(v_project_id,'') = '' OR length(v_project_id) > 128
       OR coalesce(v_command_key,'') = '' OR length(v_command_key) > 300
       OR left(v_command_key, 25) <> 'claim-settlement-execute:'
       OR (SELECT count(*) FROM jsonb_object_keys(details)) <> 5
       OR NOT details ?& ARRAY['claimId','settlementId','expectedVersion','businessDate','snapshotHash']
       OR coalesce(details->>'claimId','') = '' OR length(details->>'claimId') > 128
       OR coalesce(details->>'settlementId','') = '' OR length(details->>'settlementId') > 128
       OR coalesce(details->>'snapshotHash','') !~ '^[0-9a-f]{64}$'
       OR coalesce(details->>'businessDate','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       OR coalesce(details->>'expectedVersion','') !~ '^[1-9][0-9]{0,9}$' THEN
      RAISE EXCEPTION 'GRANT_OPERATION_INVALID';
    END IF;
    v_claim_id := details->>'claimId';
    v_settlement_id := details->>'settlementId';
    v_snapshot := details->>'snapshotHash';
    v_expected := (details->>'expectedVersion')::integer;
    v_business_date := (details->>'businessDate')::date;
    IF v_business_date < DATE '2000-01-01' OR v_business_date > DATE '9999-12-31' THEN
      RAISE EXCEPTION 'GRANT_OPERATION_INVALID';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'GRANT_OPERATION_INVALID' THEN RAISE; END IF;
    RAISE EXCEPTION 'GRANT_OPERATION_INVALID';
  END;

  -- Canonical identity/authorization locks before any domain row.
  PERFORM pg_advisory_xact_lock(hashtext('crm-user-administration'));
  PERFORM 1 FROM public."User"
    WHERE id = claims->>'sub' AND "isActive" AND "deletedAt" IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'GRANT_ACTOR_DENIED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public."UserRole" ur JOIN public."Role" r ON r.id = ur."roleId"
    WHERE ur."userId" = claims->>'sub' AND r.code = 'accountant') THEN
    RAISE EXCEPTION 'GRANT_ACTOR_DENIED';
  END IF;
  PERFORM 1 FROM public."RefreshToken"
    WHERE "userId" = claims->>'sub' AND token = claims->>'sidHash'
      AND "revokedAt" IS NULL AND "expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'GRANT_SESSION_DENIED'; END IF;

  PERFORM public.financial_period_lock();

  v_request_hash := encode(public.digest(convert_to(
    'CLAIM_SETTLEMENT_EXECUTE|' || v_claim_id || '|' || v_settlement_id || '|' ||
    v_expected::text || '|' || to_char(v_business_date, 'YYYY-MM-DD') || '|' || v_snapshot,
    'UTF8'), 'sha256'), 'hex');

  -- Claim/create the idempotent command before Project (approved order).
  INSERT INTO public."FinancialCommand"
    ("idempotencyKey","commandType","actorId","scopeKind","scopeId","projectId","requestHash","createdAt","updatedAt")
  VALUES (v_command_key, 'CLAIM_SETTLEMENT_EXECUTE', claims->>'sub', 'PROJECT',
    v_settlement_id, v_project_id, v_request_hash, now(), now())
  ON CONFLICT ("idempotencyKey") DO NOTHING
  RETURNING * INTO v_command;

  IF v_command."idempotencyKey" IS NULL THEN
    SELECT * INTO v_command FROM public."FinancialCommand" WHERE "idempotencyKey" = v_command_key FOR UPDATE;
    IF NOT FOUND OR v_command."commandType" <> 'CLAIM_SETTLEMENT_EXECUTE'
       OR v_command."actorId" <> claims->>'sub'
       OR v_command."scopeKind" <> 'PROJECT'
       OR v_command."scopeId" IS DISTINCT FROM v_settlement_id
       OR v_command."projectId" IS DISTINCT FROM v_project_id
       OR v_command."requestHash" <> v_request_hash THEN
      RAISE EXCEPTION 'CLAIM_EXECUTION_COMMAND_CONFLICT';
    END IF;
    IF v_command.status::text = 'POSTED' THEN
      IF NOT EXISTS (
        SELECT 1 FROM public."ClaimSettlement" s JOIN public."ClaimCase" c ON c.id = s."claimId"
        JOIN public."Project" p ON p.id = c."projectId"
        WHERE s.id = v_settlement_id AND s."claimId" = v_claim_id AND c."projectId" = v_project_id
          AND s.status::text = 'EXECUTED' AND p."deletedAt" IS NULL) THEN
        RAISE EXCEPTION 'CLAIM_EXECUTION_STATE_INVALID';
      END IF;
      -- Recheck expiry and live session, then consume the one-time grant for this replay.
      PERFORM crm_finance_guard.verify_payload_for(p_payload, p_mac, 'claim_settlement_execute_rpc');
      IF NOT EXISTS (SELECT 1 FROM public."User" u JOIN public."UserRole" ur ON ur."userId" = u.id
        JOIN public."Role" r ON r.id = ur."roleId" WHERE u.id = claims->>'sub'
          AND u."isActive" AND u."deletedAt" IS NULL AND r.code = 'accountant') THEN
        RAISE EXCEPTION 'GRANT_ACTOR_DENIED';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public."RefreshToken" WHERE "userId" = claims->>'sub'
        AND token = claims->>'sidHash' AND "revokedAt" IS NULL
        AND "expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')) THEN
        RAISE EXCEPTION 'GRANT_SESSION_DENIED';
      END IF;
      UPDATE crm_finance_guard.operation_grant
        SET claimed_txid = txid_current(), authorized_txid = txid_current(),
            authorized_operation = operation, consumed_at = clock_timestamp(), consumed_txid = txid_current()
        WHERE jti = v_jti AND consumed_at IS NULL;
      IF NOT FOUND THEN RAISE EXCEPTION 'GRANT_ALREADY_CONSUMED'; END IF;
      RETURN jsonb_build_object('status', 'REPLAY', 'commandKey', v_command."idempotencyKey",
        'result', v_command."resultJson");
    END IF;
    RAISE EXCEPTION 'CLAIM_EXECUTION_COMMAND_CONFLICT';
  END IF;

  SELECT * INTO project FROM public."Project"
    WHERE id = v_project_id AND "deletedAt" IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_EXECUTION_PROJECT_INVALID'; END IF;
  SELECT * INTO claim FROM public."ClaimCase"
    WHERE id = v_claim_id AND "projectId" = v_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_EXECUTION_SCOPE_INVALID'; END IF;
  SELECT * INTO settlement FROM public."ClaimSettlement"
    WHERE id = v_settlement_id AND "claimId" = v_claim_id FOR UPDATE;
  IF NOT FOUND OR settlement."requestHash" <> v_snapshot
     OR settlement.status::text <> 'APPROVED' OR settlement.version <> v_expected THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_STATE_INVALID';
  END IF;
  IF settlement."approvedBy" IS NULL OR settlement."approvedBy" = claims->>'sub' THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_INDEPENDENCE_REQUIRED';
  END IF;
  IF claim."operationStatus"::text NOT IN ('APPROVED','IN_PROGRESS','RESOLVED')
     OR claim."settlementStatus"::text <> 'PENDING' THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_STATE_INVALID';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public."ClaimSettlementLine" WHERE "settlementId" = v_settlement_id)
     OR EXISTS (SELECT 1 FROM public."ClaimSettlementLine"
       WHERE "settlementId" = v_settlement_id
         AND (NOT (("lineKind"='REVENUE_CORRECTION' AND binding ? 'originalRevenueRecognitionId') OR
               ("lineKind"='COST_CORRECTION' AND binding ?& ARRAY['originalCostRecognitionId','compensationCashDocumentId'] AND NOT binding ? 'compensationClaimLineId'))
           OR "amountKopecks" <= 0)) THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_EFFECT_UNSUPPORTED';
  END IF;

  -- Revalidate after waiting for domain locks: signature/expiry, session, role, independence.
  PERFORM crm_finance_guard.verify_payload_for(p_payload, p_mac, 'claim_settlement_execute_rpc');
  IF NOT EXISTS (SELECT 1 FROM public."User" u JOIN public."UserRole" ur ON ur."userId" = u.id
    JOIN public."Role" r ON r.id = ur."roleId" WHERE u.id = claims->>'sub'
      AND u."isActive" AND u."deletedAt" IS NULL AND r.code = 'accountant') THEN
    RAISE EXCEPTION 'GRANT_ACTOR_DENIED';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public."RefreshToken" WHERE "userId" = claims->>'sub'
    AND token = claims->>'sidHash' AND "revokedAt" IS NULL
    AND "expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')) THEN
    RAISE EXCEPTION 'GRANT_SESSION_DENIED';
  END IF;
  IF settlement."approvedBy" = claims->>'sub' THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_INDEPENDENCE_REQUIRED';
  END IF;

  v_authority_id := gen_random_uuid();
  INSERT INTO crm_finance_guard.claim_settlement_authority
    (id, grant_jti, settlement_id, claim_id, project_id, command_key, actor_id, session_hash,
     snapshot_hash, expected_version, business_date, request_hash, created_txid, created_at,
     grant_consumed_at, grant_consumed_txid)
  VALUES (v_authority_id, v_jti, v_settlement_id, v_claim_id, v_project_id, v_command_key,
    claims->>'sub', claims->>'sidHash', v_snapshot, v_expected, v_business_date, v_request_hash,
    txid_current(), clock_timestamp(), clock_timestamp(), txid_current());

  UPDATE crm_finance_guard.operation_grant
    SET claimed_txid = txid_current(), authorized_txid = txid_current(),
        authorized_operation = operation, consumed_at = clock_timestamp(), consumed_txid = txid_current()
    WHERE jti = v_jti AND consumed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'GRANT_ALREADY_CONSUMED'; END IF;

  RETURN jsonb_build_object(
    'status', 'EXECUTE', 'authorityId', v_authority_id, 'requestHash', v_request_hash,
    'actorId', claims->>'sub', 'businessDate', to_char(v_business_date, 'YYYY-MM-DD'),
    'expectedVersion', v_expected, 'claimId', v_claim_id, 'settlementId', v_settlement_id,
    'commandKey', v_command_key);
END $$;

CREATE OR REPLACE FUNCTION public.crm_claim_cost_correction_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE o public."CostRecognition"%ROWTYPE; compensation public."FinanceCashDocument"%ROWTYPE; used numeric; net numeric;
BEGIN
  IF NEW."entryType" NOT IN ('REVERSAL','CORRECTION') THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('crm-user-administration'));
  PERFORM public.financial_period_lock();
  SELECT * INTO o FROM public."CostRecognition" WHERE id=coalesce(NEW."correctionOfId",NEW."reversalOfId");
  IF NOT FOUND THEN
    IF NEW."entryType"='REVERSAL' THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'CLAIM_CORRECTION_ORIGINAL_REQUIRED' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM public."CostEvent" WHERE id=o."costEventId" FOR UPDATE;
  SELECT * INTO o FROM public."CostRecognition" WHERE id=coalesce(NEW."correctionOfId",NEW."reversalOfId") FOR UPDATE;
  IF NOT FOUND THEN
    IF NEW."entryType"='REVERSAL' THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'CLAIM_CORRECTION_ORIGINAL_REQUIRED' USING ERRCODE='23514';
  END IF;
  SELECT coalesce(sum(-"amountKopecks"::numeric),0) INTO used FROM public."CostRecognition" WHERE "correctionOfId"=o.id;
  IF NEW."entryType"='REVERSAL' THEN
    IF used>0 THEN RAISE EXCEPTION 'ORIGINAL_PARTIALLY_CORRECTED' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF o."entryType"<>'ORIGINAL' OR o."amountKopecks"<=0 OR NEW."amountKopecks">=0
    OR ROW(o."projectId",o."costEventId",o."allocationId",o."costClass",o.location,o."revenueRecognitionId") IS DISTINCT FROM ROW(NEW."projectId",NEW."costEventId",NEW."allocationId",NEW."costClass",NEW.location,NEW."revenueRecognitionId")
    OR EXISTS(SELECT 1 FROM public."CostRecognition" WHERE "reversalOfId"=o.id) OR used-NEW."amountKopecks"::numeric>o."amountKopecks"
    THEN RAISE EXCEPTION 'CLAIM_CORRECTION_LIMIT_OR_SCOPE' USING ERRCODE='23514'; END IF;
  SELECT coalesce(sum("amountKopecks"::numeric),0) INTO net FROM public."CostRecognition" WHERE "costEventId"=o."costEventId" AND location=o.location;
  IF net+NEW."amountKopecks"<0 THEN RAISE EXCEPTION 'CLAIM_CORRECTION_RESIDUAL_EXCEEDED' USING ERRCODE='23514'; END IF;
  SELECT * INTO compensation FROM public."FinanceCashDocument" WHERE id=NEW."compensationCashDocumentId" FOR UPDATE;
  IF NOT FOUND OR compensation.kind<>'SUPPLIER_REFUND' OR compensation."projectId"<>o."projectId" THEN
    RAISE EXCEPTION 'CLAIM_CORRECTION_COMPENSATION_INVALID' USING ERRCODE='23514'; END IF;
  SELECT coalesce(sum(-"amountKopecks"::numeric),0) INTO used FROM public."CostRecognition" WHERE "compensationCashDocumentId"=compensation.id;
  IF used-NEW."amountKopecks"::numeric>compensation."amountKopecks" THEN RAISE EXCEPTION 'CLAIM_CORRECTION_COMPENSATION_EXCEEDED' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public."ClaimSettlementLine" l JOIN public."ClaimSettlement" s ON s.id=l."settlementId" JOIN public."ClaimCase" c ON c.id=s."claimId"
    WHERE l.id=NEW."claimSettlementLineId" AND l."lineKind"='COST_CORRECTION' AND l.binding->>'originalCostRecognitionId'=o.id
      AND l."amountKopecks"=-NEW."amountKopecks"::numeric AND s.status='APPROVED' AND c."projectId"=o."projectId"
      AND l.binding->>'compensationCashDocumentId'=compensation.id AND NOT l.binding ? 'compensationClaimLineId') THEN RAISE EXCEPTION 'CLAIM_CORRECTION_BINDING_INVALID' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public."FinancialCommand" refund_cmd
    JOIN public."Transaction" cash ON cash.id=compensation."transactionId"
    JOIN public."FinanceCreditMovement" m ON m."cashDocumentId"=compensation.id
    JOIN public."FinanceCredit" credit ON credit.id=m."creditId"
    JOIN public."FinanceCashDocument" advance ON advance.id=credit."sourceCashDocumentId"
    JOIN public."FinancialCommand" advance_cmd ON advance_cmd."idempotencyKey"=advance."commandKey"
    JOIN public."Transaction" advance_cash ON advance_cash.id=advance."transactionId"
    WHERE refund_cmd."idempotencyKey"=compensation."commandKey" AND refund_cmd.status='POSTED'
      AND refund_cmd."commandType"='SUPPLIER_REFUND' AND refund_cmd."resultKind"='SUPPLIER_REFUND' AND refund_cmd."resultId"=m.id
      AND refund_cmd."scopeKind"='PROJECT' AND refund_cmd."scopeId"=o."projectId" AND refund_cmd."projectId"=o."projectId"
      AND refund_cmd."actorId"=compensation."createdBy" AND compensation."amountKopecks">0 AND compensation.currency='RUB'
      AND refund_cmd."resultJson"->>'transactionId'=cash.id AND refund_cmd."resultJson"->>'cashDocumentId'=compensation.id
      AND refund_cmd."resultJson"->>'movementId'=m.id AND refund_cmd."resultJson"->>'creditId'=credit.id
      AND refund_cmd."resultJson"->>'sourceCashDocumentId'=advance.id AND refund_cmd."resultJson"->>'amountKopecks'=compensation."amountKopecks"::text
      AND cash.status='confirmed' AND cash."deletedAt" IS NULL AND cash.type='income' AND cash.source='supplier_refund'
      AND cash."projectId"=o."projectId" AND cash."counterpartyId"=compensation."counterpartyId" AND cash."externalId"=compensation."commandKey"
      AND round(cash.amount*100)=compensation."amountKopecks" AND cash."createdBy"=compensation."createdBy"
      AND m.kind='REFUND' AND m."amountKopecks"=compensation."amountKopecks" AND m."commandKey"=compensation."commandKey"
      AND m."businessDate"=compensation."businessDate" AND m."periodKey"=compensation."periodKey" AND m."createdBy"=compensation."createdBy"
      AND credit.kind='SUPPLIER_ADVANCE' AND credit."projectId"=o."projectId" AND credit."counterpartyId"=compensation."counterpartyId"
      AND credit."originalKopecks">=compensation."amountKopecks" AND advance.kind='SUPPLIER_ADVANCE' AND advance."projectId"=o."projectId"
      AND advance."counterpartyId"=credit."counterpartyId" AND advance."amountKopecks"=credit."originalKopecks" AND advance."commandKey"=credit."commandKey"
      AND advance_cmd.status='POSTED' AND advance_cmd."commandType"='SUPPLIER_ADVANCE' AND advance_cmd."resultKind"='SUPPLIER_ADVANCE'
      AND advance_cmd."resultId"=advance_cash.id AND advance_cmd."projectId"=o."projectId" AND advance_cmd."actorId"=advance."createdBy"
      AND advance_cmd."resultJson"->>'transactionId'=advance_cash.id AND advance_cmd."resultJson"->>'cashDocumentId'=advance.id AND advance_cmd."resultJson"->>'creditId'=credit.id
      AND advance_cash.status='confirmed' AND advance_cash."deletedAt" IS NULL AND advance_cash.type='expense' AND advance_cash.source='supplier_advance'
      AND advance_cash."projectId"=o."projectId" AND advance_cash."counterpartyId"=credit."counterpartyId" AND advance_cash."externalId"=advance."commandKey"
      AND round(advance_cash.amount*100)=advance."amountKopecks" AND advance_cash."createdBy"=advance."createdBy") THEN
    RAISE EXCEPTION 'CLAIM_CORRECTION_COMPENSATION_INVALID' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM crm_finance_guard.claim_settlement_authority_for_command(NEW."commandKey") a
    JOIN public."ClaimSettlement" s ON s.id=a.settlement_id
    JOIN public."ClaimSettlementLine" sl ON sl.id=NEW."claimSettlementLineId" AND sl."settlementId"=s.id
    JOIN public."FinancialCommand" cmd ON cmd."idempotencyKey"=NEW."commandKey"
    WHERE s.status='APPROVED' AND a.command_key=NEW."commandKey" AND a.actor_id=cmd."actorId"
      AND a.project_id=NEW."projectId" AND a.claim_id=s."claimId" AND cmd.status='IN_PROGRESS' AND cmd."commandType"='CLAIM_SETTLEMENT_EXECUTE'
      AND cmd."scopeKind"='PROJECT' AND cmd."projectId"=NEW."projectId" AND cmd."scopeId"=s.id
      AND a.expected_version=s.version AND a.snapshot_hash=s."requestHash" AND cmd."requestHash"=a.request_hash
      AND a.business_date=NEW."businessDate" AND NEW."periodKey"::text=to_char(a.business_date,'YYYY-MM')
      AND sl."lineKind"='COST_CORRECTION' AND sl.binding->>'originalCostRecognitionId'=NEW."correctionOfId"
      AND sl.binding->>'compensationCashDocumentId'=NEW."compensationCashDocumentId" AND NOT sl.binding ? 'compensationClaimLineId'
  ) THEN RAISE EXCEPTION 'CLAIM_FINANCIAL_EXECUTION_AUTHORITY_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.crm_claim_financial_effect_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public."ClaimSettlementLine" l JOIN public."ClaimSettlement" s ON s.id=l."settlementId" JOIN public."ClaimLine" cl ON cl.id=l."claimLineId" JOIN public."ClaimCase" c ON c.id=cl."claimId"
    JOIN public."FinancialCommand" cmd ON cmd."idempotencyKey"=NEW."commandKey" AND cmd."projectId"=c."projectId"
    WHERE l.id=NEW."settlementLineId" AND s.id=NEW."settlementId" AND cl.id=NEW."claimLineId" AND c.id=NEW."claimId" AND s."claimId"=c.id AND s.status='APPROVED' AND cmd.status='IN_PROGRESS') THEN
    RAISE EXCEPTION 'CLAIM_EFFECT_SCOPE_INVALID' USING ERRCODE='23514';
  END IF;
  IF NOT ((NEW.kind='REVENUE_CORRECTION' AND NEW."revenueRecognitionId" IS NOT NULL) OR (NEW.kind='COST_CORRECTION' AND NEW."costRecognitionId" IS NOT NULL)) THEN
    RAISE EXCEPTION 'CLAIM_FINANCIAL_EXECUTION_NOT_ENABLED' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM crm_finance_guard.claim_settlement_authority_for(NEW."settlementId") a
    JOIN public."ClaimSettlement" s ON s.id=a.settlement_id
    JOIN public."ClaimCase" c ON c.id=s."claimId"
    JOIN public."FinancialCommand" cmd ON cmd."idempotencyKey"=a.command_key
    JOIN public."ClaimSettlementLine" sl ON sl.id=NEW."settlementLineId" AND sl."settlementId"=s.id
    LEFT JOIN public."RevenueRecognition" r ON r.id=NEW."revenueRecognitionId"
    LEFT JOIN public."CostRecognition" cr ON cr.id=NEW."costRecognitionId"
    WHERE a.settlement_id=NEW."settlementId" AND a.claim_id=NEW."claimId" AND a.project_id=c."projectId"
      AND a.command_key=NEW."commandKey"
      AND a.actor_id=cmd."actorId" AND a.snapshot_hash=s."requestHash" AND a.expected_version=s.version
      AND s.status='APPROVED' AND cmd.status='IN_PROGRESS' AND cmd."commandType"='CLAIM_SETTLEMENT_EXECUTE'
      AND cmd."scopeKind"='PROJECT' AND cmd."scopeId"=s.id
      AND a.business_date=NEW."businessDate" AND NEW."periodKey"::text=to_char(a.business_date,'YYYY-MM')
      AND cmd."requestHash"=a.request_hash AND sl."amountKopecks"=NEW."amountKopecks"
      AND ((NEW.kind='REVENUE_CORRECTION' AND sl."lineKind"='REVENUE_CORRECTION' AND r."entryType"='CORRECTION' AND r."claimSettlementLineId"=sl.id AND r."projectId"=c."projectId"
        AND r."commandKey"=NEW."commandKey" AND r."amountKopecks"=-NEW."amountKopecks" AND r."correctionOfId"=sl.binding->>'originalRevenueRecognitionId'
        AND r."businessDate"=NEW."businessDate" AND r."periodKey"=NEW."periodKey")
        OR (NEW.kind='COST_CORRECTION' AND sl."lineKind"='COST_CORRECTION' AND cr."entryType"='CORRECTION' AND cr."claimSettlementLineId"=sl.id AND cr."projectId"=c."projectId"
        AND cr."commandKey"=NEW."commandKey" AND cr."amountKopecks"=-NEW."amountKopecks" AND cr."correctionOfId"=sl.binding->>'originalCostRecognitionId'
        AND cr."compensationCashDocumentId"=sl.binding->>'compensationCashDocumentId' AND NOT sl.binding ? 'compensationClaimLineId'
        AND cr."businessDate"=NEW."businessDate" AND cr."periodKey"=NEW."periodKey"))
  ) THEN RAISE EXCEPTION 'CLAIM_EFFECT_AUTHORITY_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.crm_claim_settlement_execution_reconcile(p_settlement_id text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  s public."ClaimSettlement"%ROWTYPE;
  c public."ClaimCase"%ROWTYPE;
  cmd public."FinancialCommand"%ROWTYPE;
  a record;
  v_expected_hash text;
  v_line_count bigint;
  v_effect_count bigint;
  v_effect_ids text[];
  v_rev_ids text[];
  v_cost_ids text[];
  v_rev_count bigint;
  v_cost_count bigint;
  v_event public."ClaimEvent"%ROWTYPE;
  v_count bigint;
BEGIN
  SELECT * INTO s FROM public."ClaimSettlement" WHERE id=p_settlement_id;
  IF NOT FOUND OR s.status<>'EXECUTED' THEN RETURN; END IF;
  SELECT * INTO c FROM public."ClaimCase" WHERE id=s."claimId";
  IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_EXECUTION_CLAIM_MISSING' USING ERRCODE='23514'; END IF;
  SELECT * INTO a FROM crm_finance_guard.claim_settlement_authority_for(s.id);
  IF NOT FOUND THEN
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
      sl."lineKind" NOT IN ('REVENUE_CORRECTION','COST_CORRECTION') OR sl."amountKopecks"<=0
      OR (SELECT count(*) FROM public."ClaimFinancialEffect" f
          WHERE f."settlementLineId"=sl.id AND f."settlementId"=s.id AND f."claimId"=s."claimId"
            AND f."claimLineId"=sl."claimLineId" AND f.kind::text=sl."lineKind"::text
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
    LEFT JOIN public."CostRecognition" cr ON cr.id=f."costRecognitionId"
    WHERE sl."settlementId"=s.id AND (
      (sl."lineKind"='REVENUE_CORRECTION' AND (r.id IS NULL OR r."entryType"<>'CORRECTION' OR r."amountKopecks"<>-sl."amountKopecks"
        OR r."correctionOfId" IS DISTINCT FROM sl.binding->>'originalRevenueRecognitionId' OR r."claimSettlementLineId" IS DISTINCT FROM sl.id
        OR r."projectId"<>c."projectId" OR r."commandKey"<>s."executionCommandKey" OR r."businessDate"<>a.business_date OR r."periodKey"::text<>to_char(a.business_date,'YYYY-MM')))
      OR (sl."lineKind"='COST_CORRECTION' AND (cr.id IS NULL OR cr."entryType"<>'CORRECTION' OR cr."amountKopecks"<>-sl."amountKopecks"
        OR cr."correctionOfId" IS DISTINCT FROM sl.binding->>'originalCostRecognitionId' OR cr."compensationCashDocumentId" IS DISTINCT FROM sl.binding->>'compensationCashDocumentId'
        OR sl.binding ? 'compensationClaimLineId' OR cr."claimSettlementLineId" IS DISTINCT FROM sl.id OR cr."projectId"<>c."projectId"
        OR cr."commandKey"<>s."executionCommandKey" OR cr."businessDate"<>a.business_date OR cr."periodKey"::text<>to_char(a.business_date,'YYYY-MM')))
    )
  ) THEN RAISE EXCEPTION 'CLAIM_EXECUTION_CORRECTION_MISMATCH' USING ERRCODE='23514'; END IF;
  SELECT count(*) FILTER(WHERE "lineKind"='REVENUE_CORRECTION'),count(*) FILTER(WHERE "lineKind"='COST_CORRECTION') INTO v_rev_count,v_cost_count FROM public."ClaimSettlementLine" WHERE "settlementId"=s.id;
  IF (SELECT count(*) FROM public."RevenueRecognition" WHERE "commandKey"=s."executionCommandKey")<>v_rev_count
    OR (SELECT count(*) FROM public."CostRecognition" WHERE "commandKey"=s."executionCommandKey")<>v_cost_count THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_CORRECTION_COUNT' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM public."CostEvent" WHERE "commandKey"=s."executionCommandKey") OR EXISTS(SELECT 1 FROM public."FinanceCashDocument" WHERE "commandKey"=s."executionCommandKey")
    OR EXISTS(SELECT 1 FROM public."FinanceCredit" WHERE "commandKey"=s."executionCommandKey") OR EXISTS(SELECT 1 FROM public."FinanceCreditMovement" WHERE "commandKey"=s."executionCommandKey")
    OR EXISTS(SELECT 1 FROM public."ProjectPaymentRefund" WHERE "commandKey"=s."executionCommandKey") OR EXISTS(SELECT 1 FROM public."Transaction" WHERE "externalId"=s."executionCommandKey")
    OR EXISTS(SELECT 1 FROM public."InventoryValuationLedger" WHERE "commandKey"=s."executionCommandKey")
    OR EXISTS(SELECT 1 FROM public."WorkshopWipOperation" WHERE "idempotencyKey"=s."executionCommandKey")
    OR EXISTS(SELECT 1 FROM public."WorkshopWipMovement" w LEFT JOIN public."WorkshopWipOperation" op ON op.id=w."operationId"
       LEFT JOIN public."CostEvent" ce ON ce.id=w."costEventId" LEFT JOIN public."InventoryValuationLedger" il ON il.id=w."inventoryValuationLedgerId"
       WHERE op."idempotencyKey"=s."executionCommandKey" OR ce."commandKey"=s."executionCommandKey" OR il."commandKey"=s."executionCommandKey") THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_EXTRA_LEDGER_ROWS' USING ERRCODE='23514'; END IF;

  IF cmd."resultJson"->>'settlementId' IS DISTINCT FROM s.id
     OR cmd."resultJson"->>'claimId' IS DISTINCT FROM s."claimId"
     OR cmd."resultJson"->>'commandKey' IS DISTINCT FROM s."executionCommandKey"
     OR cmd."resultJson"->>'executedBy' IS DISTINCT FROM s."executedBy"
     OR cmd."resultJson"->>'requestHash' IS DISTINCT FROM v_expected_hash
     OR cmd."resultJson"->>'businessDate' IS DISTINCT FROM to_char(a.business_date,'YYYY-MM-DD') THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_RESULT_JSON' USING ERRCODE='23514';
  END IF;
  SELECT coalesce(array_agg(id::text ORDER BY id::text),'{}'::text[]),
         coalesce(array_agg("revenueRecognitionId" ORDER BY "revenueRecognitionId") FILTER(WHERE "revenueRecognitionId" IS NOT NULL),'{}'::text[]),
         coalesce(array_agg("costRecognitionId" ORDER BY "costRecognitionId") FILTER(WHERE "costRecognitionId" IS NOT NULL),'{}'::text[])
    INTO v_effect_ids, v_rev_ids, v_cost_ids
    FROM public."ClaimFinancialEffect"
    WHERE "settlementId"=s.id AND "commandKey"=s."executionCommandKey";
  IF (SELECT coalesce(array_agg(value ORDER BY value),'{}'::text[]) FROM jsonb_array_elements_text(coalesce(cmd."resultJson"->'effectIds','[]'::jsonb))) IS DISTINCT FROM v_effect_ids
     OR (SELECT coalesce(array_agg(value ORDER BY value),'{}'::text[]) FROM jsonb_array_elements_text(coalesce(cmd."resultJson"->'revenueCorrectionIds','[]'::jsonb))) IS DISTINCT FROM v_rev_ids
     OR (SELECT coalesce(array_agg(value ORDER BY value),'{}'::text[]) FROM jsonb_array_elements_text(coalesce(cmd."resultJson"->'costCorrectionIds','[]'::jsonb))) IS DISTINCT FROM v_cost_ids
     OR (SELECT coalesce(array_agg(value ORDER BY value),'{}'::text[]) FROM jsonb_array_elements_text(coalesce(v_event.payload->'effectIds','[]'::jsonb))) IS DISTINCT FROM v_effect_ids
     OR (SELECT coalesce(array_agg(value ORDER BY value),'{}'::text[]) FROM jsonb_array_elements_text(coalesce(v_event.payload->'revenueCorrectionIds','[]'::jsonb))) IS DISTINCT FROM v_rev_ids
     OR (SELECT coalesce(array_agg(value ORDER BY value),'{}'::text[]) FROM jsonb_array_elements_text(coalesce(v_event.payload->'costCorrectionIds','[]'::jsonb))) IS DISTINCT FROM v_cost_ids THEN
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
      AND (SELECT coalesce(array_agg(value ORDER BY value),'{}'::text[]) FROM jsonb_array_elements_text(coalesce(ob.payload->'costCorrectionIds','[]'::jsonb))) = v_cost_ids
  ) THEN RAISE EXCEPTION 'CLAIM_EXECUTION_OUTBOX_INVALID' USING ERRCODE='23514'; END IF;
END $$;

-- Existing immutable-register triggers deny UPDATE, including these row-lock columns.
GRANT UPDATE (id) ON public."CostEvent",public."CostRecognition",public."FinanceCashDocument" TO crm_finance_runtime;
GRANT SELECT ("commandKey",id) ON public."InventoryValuationLedger" TO crm_finance_runtime;
GRANT SELECT ("operationId","costEventId","inventoryValuationLedgerId") ON public."WorkshopWipMovement" TO crm_finance_runtime;
GRANT SELECT (id,"idempotencyKey") ON public."WorkshopWipOperation" TO crm_finance_runtime;
COMMIT;
