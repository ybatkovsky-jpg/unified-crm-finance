-- FIN-D.3A-REMEDIATION-02 (D3A-R04): closed authority table readable only through
-- narrow SECURITY DEFINER helpers owned by the limited guard role, and minimal runtime
-- privileges for the REVENUE_CORRECTION execute path. Migrations 141-143 stay unchanged.
BEGIN;

-- 1. Narrow current-transaction authority readers (owner: crm_payment_receipt_guard).
CREATE OR REPLACE FUNCTION crm_finance_guard.claim_settlement_authority_for(p_settlement_id text)
RETURNS TABLE (
  settlement_id text, claim_id text, project_id text, command_key text, actor_id text,
  snapshot_hash text, expected_version integer, business_date date, request_hash text
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.settlement_id, a.claim_id, a.project_id, a.command_key, a.actor_id,
         a.snapshot_hash, a.expected_version, a.business_date, a.request_hash
  FROM crm_finance_guard.claim_settlement_authority a
  WHERE a.settlement_id = p_settlement_id
    AND a.created_txid = txid_current()
    AND a.grant_consumed_txid = txid_current()
$$;

CREATE OR REPLACE FUNCTION crm_finance_guard.claim_settlement_authority_for_command(p_command_key text)
RETURNS TABLE (
  settlement_id text, claim_id text, project_id text, command_key text, actor_id text,
  snapshot_hash text, expected_version integer, business_date date, request_hash text
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.settlement_id, a.claim_id, a.project_id, a.command_key, a.actor_id,
         a.snapshot_hash, a.expected_version, a.business_date, a.request_hash
  FROM crm_finance_guard.claim_settlement_authority a
  WHERE a.command_key = p_command_key
    AND a.created_txid = txid_current()
    AND a.grant_consumed_txid = txid_current()
$$;

ALTER FUNCTION crm_finance_guard.claim_settlement_authority_for(text) OWNER TO crm_payment_receipt_guard;
ALTER FUNCTION crm_finance_guard.claim_settlement_authority_for_command(text) OWNER TO crm_payment_receipt_guard;

REVOKE ALL ON FUNCTION crm_finance_guard.claim_settlement_authority_for(text),
  crm_finance_guard.claim_settlement_authority_for_command(text)
  FROM PUBLIC, crm_finance_runtime, crm_finance_auth_broker, crm_trusted_session_issuer,
       crm_identity_guard, crm_governance_guard, crm_governance_svc,
       crm_payment_receipt_guard, crm_payment_received_guard, crm_wip_guard;

GRANT EXECUTE ON FUNCTION crm_finance_guard.claim_settlement_authority_for(text),
  crm_finance_guard.claim_settlement_authority_for_command(text) TO crm_finance_runtime;

-- 2. SECURITY INVOKER guards/reconciliation call the helpers instead of the closed table.
CREATE OR REPLACE FUNCTION public.crm_claim_settlement_header_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE c public."ClaimCase"%ROWTYPE; p public."Project"%ROWTYPE; reviewer text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('crm-user-administration'));
  PERFORM public.financial_period_lock();
  SELECT p0.* INTO p FROM public."Project" p0 JOIN public."ClaimCase" c0 ON c0."projectId"=p0.id
    WHERE c0.id=NEW."claimId" AND p0."deletedAt" IS NULL FOR UPDATE OF p0;
  IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_PROJECT_INVALID' USING ERRCODE='23514'; END IF;
  SELECT * INTO c FROM public."ClaimCase" WHERE id=NEW."claimId" FOR UPDATE;
  IF NOT FOUND OR c."projectId"<>p.id OR c."operationStatus" NOT IN ('APPROVED','IN_PROGRESS','RESOLVED') OR c."settlementStatus"<>'PENDING' THEN
    RAISE EXCEPTION 'CLAIM_SETTLEMENT_CASE_INELIGIBLE' USING ERRCODE='23514';
  END IF;
  UPDATE public."ClaimSettlementFence" SET epoch=epoch+1 WHERE "projectId"=p.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_FENCE_MISSING' USING ERRCODE='23514'; END IF;

  IF TG_OP='INSERT' THEN
    IF NEW.status<>'SUBMITTED' OR NEW.version<>1 OR NEW."claimVersion"<>c.version THEN
      RAISE EXCEPTION 'CLAIM_SETTLEMENT_SUBMISSION_INVALID' USING ERRCODE='23514';
    END IF;
    PERFORM 1 FROM public."User" u JOIN public."UserRole" ur ON ur."userId"=u.id
      JOIN public."Role" r ON r.id=ur."roleId"
      WHERE u.id=NEW."createdBy" AND u."isActive" AND u."deletedAt" IS NULL AND (
        r.code IN ('admin','director','accountant','technologist','supply') OR
        (r.code IN ('manager_designer','installer','storekeeper') AND (
          p."managerId"=u.id OR EXISTS(SELECT 1 FROM public."ProjectMember" pm
            WHERE pm."projectId"=p.id AND pm."userId"=u.id AND pm."leftAt" IS NULL)
        ))) LIMIT 1 FOR SHARE OF u,ur,r;
    IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_CREATOR_FORBIDDEN' USING ERRCODE='23514'; END IF;
    NEW."mutationTxid":=txid_current();
  ELSE
    IF NOT ((OLD.status='SUBMITTED' AND NEW.status IN ('APPROVED','REJECTED'))
         OR (OLD.status='APPROVED' AND NEW.status IN ('VOIDED','EXECUTED')))
      OR NEW.version<>OLD.version+1
      OR ROW(NEW.id,NEW."claimId",NEW."claimVersion",NEW."idempotencyKey",NEW."requestHash",NEW."createdBy",NEW."createdAt",NEW."mutationTxid")
         IS DISTINCT FROM ROW(OLD.id,OLD."claimId",OLD."claimVersion",OLD."idempotencyKey",OLD."requestHash",OLD."createdBy",OLD."createdAt",OLD."mutationTxid")
      THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_REVIEW_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
    IF NEW.status IN ('VOIDED','EXECUTED') AND ROW(NEW."approvedBy",NEW."approvedAt",NEW."rejectedBy",NEW."rejectedAt",NEW.reason)
      IS DISTINCT FROM ROW(OLD."approvedBy",OLD."approvedAt",OLD."rejectedBy",OLD."rejectedAt",OLD.reason) THEN
      RAISE EXCEPTION 'CLAIM_SETTLEMENT_REVIEW_TRANSITION_INVALID' USING ERRCODE='23514';
    END IF;
    IF NEW.status='EXECUTED' THEN
      IF NEW."executedBy" IS NULL OR NEW."executedAt" IS NULL OR NEW."executionCommandKey" IS NULL
         OR OLD."executedBy" IS NOT NULL OR OLD."executedAt" IS NOT NULL OR OLD."executionCommandKey" IS NOT NULL THEN
        RAISE EXCEPTION 'CLAIM_SETTLEMENT_EXECUTION_INVALID' USING ERRCODE='23514';
      END IF;
      IF NEW."executedBy"=NEW."approvedBy" THEN
        RAISE EXCEPTION 'CLAIM_SETTLEMENT_INDEPENDENT_EXECUTOR_REQUIRED' USING ERRCODE='23514';
      END IF;
      PERFORM 1 FROM public."User" u JOIN public."UserRole" ur ON ur."userId"=u.id
        JOIN public."Role" r ON r.id=ur."roleId" WHERE u.id=NEW."executedBy"
          AND u."isActive" AND u."deletedAt" IS NULL AND r.code='accountant'
        LIMIT 1;
      IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_ACCOUNTANT_REQUIRED' USING ERRCODE='23514'; END IF;
      IF NOT EXISTS (
        SELECT 1 FROM crm_finance_guard.claim_settlement_authority_for(NEW.id) a
        JOIN public."FinancialCommand" cmd ON cmd."idempotencyKey"=a.command_key
        WHERE a.settlement_id=NEW.id AND a.claim_id=NEW."claimId" AND a.project_id=p.id
          AND a.command_key=NEW."executionCommandKey" AND a.actor_id=NEW."executedBy"
          AND a.snapshot_hash=NEW."requestHash"
          AND a.expected_version=OLD.version
          AND cmd."commandType"='CLAIM_SETTLEMENT_EXECUTE' AND cmd.status='IN_PROGRESS'
          AND cmd."actorId"=NEW."executedBy" AND cmd."projectId"=p.id
          AND cmd."scopeKind"='PROJECT' AND cmd."scopeId"=NEW.id
      ) THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_EXECUTION_AUTHORITY_REQUIRED' USING ERRCODE='23514'; END IF;
      RETURN NEW;
    END IF;
    reviewer:=CASE WHEN NEW.status='APPROVED' THEN NEW."approvedBy" WHEN NEW.status='REJECTED' THEN NEW."rejectedBy" ELSE NEW."voidedBy" END;
    IF reviewer IS NULL OR reviewer=OLD."createdBy" THEN
      RAISE EXCEPTION 'CLAIM_SETTLEMENT_INDEPENDENT_DIRECTOR_REQUIRED' USING ERRCODE='23514';
    END IF;
    PERFORM 1 FROM public."User" u JOIN public."UserRole" ur ON ur."userId"=u.id
      JOIN public."Role" r ON r.id=ur."roleId" WHERE u.id=reviewer AND u."isActive" AND u."deletedAt" IS NULL AND r.code='director'
      LIMIT 1 FOR SHARE OF u,ur,r;
    IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_INDEPENDENT_DIRECTOR_REQUIRED' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.crm_claim_case_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE project public."Project"%ROWTYPE;
BEGIN
  IF TG_OP='INSERT' THEN
    SELECT * INTO project FROM public."Project" WHERE id=NEW."projectId" AND "deletedAt" IS NULL;
    IF NOT FOUND OR NEW."contactId" IS DISTINCT FROM project."contactId"
      OR NEW."operationStatus"<>'DRAFT' OR NEW.version<>1
      OR NEW."settlementStatus" NOT IN ('PENDING','NOT_REQUIRED')
      OR NEW."approvedBy" IS NOT NULL OR NEW."approvedAt" IS NOT NULL
      OR NEW."closedBy" IS NOT NULL OR NEW."closedAt" IS NOT NULL OR NEW."cancelReason" IS NOT NULL
      THEN RAISE EXCEPTION 'CLAIM_INITIAL_STATE_INVALID' USING ERRCODE='23514'; END IF;
    IF NEW."caseType"='WARRANTY' AND (project."warrantyStartDate" IS NULL OR project."warrantyEndDate" IS NULL
      OR NEW."discoveredAt" NOT BETWEEN project."warrantyStartDate"::date AND project."warrantyEndDate"::date)
      THEN RAISE EXCEPTION 'CLAIM_WARRANTY_INVALID' USING ERRCODE='23514'; END IF;
    IF NEW."acceptanceActId" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public."AcceptanceAct"
      WHERE id=NEW."acceptanceActId" AND "projectId"=NEW."projectId"
      AND (NEW."caseType"<>'WARRANTY' OR (status='signed' AND "signedAt" IS NOT NULL)))
      THEN RAISE EXCEPTION 'CLAIM_ACT_INVALID' USING ERRCODE='23514'; END IF;
    NEW."mutationTxid":=txid_current();
    RETURN NEW;
  END IF;
  IF OLD."operationStatus" IN ('REJECTED','CLOSED','CANCELLED')
    OR NEW.id<>OLD.id OR NEW.number<>OLD.number OR NEW."projectId"<>OLD."projectId"
    OR NEW."contactId" IS DISTINCT FROM OLD."contactId" OR NEW."acceptanceActId" IS DISTINCT FROM OLD."acceptanceActId"
    OR NEW."caseType"<>OLD."caseType" OR NEW."discoveredAt"<>OLD."discoveredAt" OR NEW."businessDate"<>OLD."businessDate"
    OR NEW."createdBy"<>OLD."createdBy" OR NEW."createdAt"<>OLD."createdAt" OR NEW.version<>OLD.version+1
    OR (OLD."operationStatus"<>'DRAFT' AND (NEW.description<>OLD.description OR NEW."reasonCode"<>OLD."reasonCode"))
    OR (NEW."responsibleUserId" IS DISTINCT FROM OLD."responsibleUserId" AND OLD."operationStatus" NOT IN ('DRAFT','SUBMITTED','APPROVED','IN_PROGRESS'))
    THEN RAISE EXCEPTION 'CLAIM_IMMUTABLE_STATE' USING ERRCODE='23514'; END IF;
  IF NEW."operationStatus"<>OLD."operationStatus" AND NOT (
    (OLD."operationStatus"='DRAFT' AND NEW."operationStatus" IN ('SUBMITTED','CANCELLED')) OR
    (OLD."operationStatus"='SUBMITTED' AND NEW."operationStatus" IN ('APPROVED','REJECTED','CANCELLED')) OR
    (OLD."operationStatus"='APPROVED' AND NEW."operationStatus" IN ('IN_PROGRESS','CANCELLED')) OR
    (OLD."operationStatus"='IN_PROGRESS' AND NEW."operationStatus"='RESOLVED') OR
    (OLD."operationStatus"='RESOLVED' AND NEW."operationStatus"='CLOSED'))
    THEN RAISE EXCEPTION 'CLAIM_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  IF NEW."operationStatus"='CANCELLED' AND OLD."operationStatus"<>'CANCELLED'
     AND EXISTS(SELECT 1 FROM public."ClaimSettlement" s WHERE s."claimId"=NEW.id AND s.status='EXECUTED') THEN
    RAISE EXCEPTION 'CLAIM_EXECUTED_SETTLEMENT_CANCEL_FORBIDDEN' USING ERRCODE='23514'; END IF;
  IF NEW."operationStatus"='APPROVED' AND OLD."operationStatus"<>'APPROVED' THEN
    IF NEW."approvedBy" IS NULL OR NEW."approvedAt" IS NULL OR NEW."approvedBy"=NEW."createdBy"
      OR NOT EXISTS(SELECT 1 FROM public."User" u JOIN public."UserRole" ur ON ur."userId"=u.id
        JOIN public."Role" r ON r.id=ur."roleId" WHERE u.id=NEW."approvedBy"
        AND u."isActive" AND u."deletedAt" IS NULL AND r.code IN ('admin','director'))
      THEN RAISE EXCEPTION 'CLAIM_REVIEW_INVALID' USING ERRCODE='23514'; END IF;
  ELSIF NEW."approvedBy" IS DISTINCT FROM OLD."approvedBy" OR NEW."approvedAt" IS DISTINCT FROM OLD."approvedAt"
    THEN RAISE EXCEPTION 'CLAIM_REVIEW_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF NEW."operationStatus"='CLOSED' THEN
    IF NEW."closedBy" IS NULL OR NEW."closedAt" IS NULL OR NEW."settlementStatus" NOT IN ('SETTLED','NOT_REQUIRED')
      OR NOT EXISTS(SELECT 1 FROM public."User" u JOIN public."UserRole" ur ON ur."userId"=u.id
        JOIN public."Role" r ON r.id=ur."roleId" WHERE u.id=NEW."closedBy"
        AND u."isActive" AND u."deletedAt" IS NULL AND r.code IN ('admin','director'))
      THEN RAISE EXCEPTION 'CLAIM_CLOSE_INVALID' USING ERRCODE='23514'; END IF;
  ELSIF NEW."closedBy" IS DISTINCT FROM OLD."closedBy" OR NEW."closedAt" IS DISTINCT FROM OLD."closedAt"
    THEN RAISE EXCEPTION 'CLAIM_CLOSE_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF NEW."operationStatus"='CANCELLED' THEN
    IF coalesce(btrim(NEW."cancelReason"),'')='' THEN RAISE EXCEPTION 'CLAIM_CANCEL_REASON_REQUIRED' USING ERRCODE='23514'; END IF;
  ELSIF NEW."cancelReason" IS DISTINCT FROM OLD."cancelReason"
    THEN RAISE EXCEPTION 'CLAIM_CANCEL_REASON_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF NEW."settlementStatus" IS DISTINCT FROM OLD."settlementStatus" AND NOT (
    (NEW."operationStatus" IN ('REJECTED','CANCELLED') AND NEW."settlementStatus"='NOT_REQUIRED')
    OR (OLD."operationStatus"='DRAFT' AND NEW."operationStatus"='DRAFT' AND NEW."settlementStatus" IN ('PENDING','NOT_REQUIRED'))
    OR (OLD."settlementStatus"='PENDING' AND NEW."settlementStatus"='SETTLED'
        AND NEW."operationStatus"=OLD."operationStatus"
        AND OLD."operationStatus" IN ('APPROVED','IN_PROGRESS','RESOLVED')
        AND EXISTS (
          SELECT 1 FROM public."ClaimSettlement" s
          JOIN crm_finance_guard.claim_settlement_authority_for(s.id) a ON true
          WHERE s."claimId"=NEW.id AND s.status='EXECUTED' AND a.actor_id=s."executedBy" AND a.command_key=s."executionCommandKey" AND a.snapshot_hash=s."requestHash"
        )))
    THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_NOT_AVAILABLE' USING ERRCODE='23514'; END IF;
  NEW."mutationTxid":=txid_current();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.crm_claim_line_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE claim_status public."ClaimOperationStatus"; mutation_txid bigint;
BEGIN
  SELECT "operationStatus","mutationTxid" INTO claim_status,mutation_txid FROM public."ClaimCase" WHERE id=NEW."claimId";
  IF NOT FOUND OR mutation_txid IS DISTINCT FROM txid_current() THEN RAISE EXCEPTION 'CLAIM_LINE_PARENT_EVENT_REQUIRED' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF claim_status<>'DRAFT' OR NEW.status<>'DRAFT' THEN RAISE EXCEPTION 'CLAIM_LINE_DRAFT_REQUIRED' USING ERRCODE='23514'; END IF;
  ELSE
    IF NEW.id<>OLD.id OR NEW."claimId"<>OLD."claimId" OR NEW."createdAt"<>OLD."createdAt"
      OR ((claim_status<>'DRAFT' OR OLD.status<>'DRAFT') AND (NEW."lineKind"<>OLD."lineKind" OR NEW."amountKopecks"<>OLD."amountKopecks" OR NEW.description<>OLD.description))
      OR (NEW.status<>OLD.status AND NOT (
        OLD.status='DRAFT' AND NEW.status='APPROVED' AND claim_status='APPROVED'
        OR OLD.status='DRAFT' AND NEW.status='CANCELLED' AND claim_status='DRAFT'
        OR OLD.status IN ('DRAFT','APPROVED') AND NEW.status='CANCELLED' AND claim_status IN ('REJECTED','CANCELLED')
        OR (OLD.status IN ('DRAFT','APPROVED') AND NEW.status='EXECUTED' AND claim_status IN ('APPROVED','IN_PROGRESS','RESOLVED')
            AND EXISTS (
              SELECT 1 FROM public."ClaimSettlement" s
              JOIN public."ClaimSettlementLine" sl ON sl."settlementId"=s.id
              JOIN crm_finance_guard.claim_settlement_authority_for(s.id) a ON true
              WHERE s."claimId"=NEW."claimId" AND s.status='EXECUTED' AND sl."claimLineId"=NEW.id
                AND a.actor_id=s."executedBy" AND a.command_key=s."executionCommandKey"
            ))))
      OR claim_status IN ('CLOSED','REJECTED','CANCELLED') AND NEW.status=OLD.status
      THEN RAISE EXCEPTION 'CLAIM_LINE_IMMUTABLE' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.crm_claim_line_financial_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NEW."lineKind"::text IN ('REVENUE_CORRECTION','COST_CORRECTION','CLIENT_COMPENSATION','SUPPLIER_RECOVERY','STOCK_RETURN')
    AND NEW.status::text='APPROVED' THEN
    RAISE EXCEPTION 'CLAIM_FINANCIAL_LINE_APPROVAL_REQUIRES_D2B' USING ERRCODE='23514';
  END IF;
  IF NEW."lineKind"::text IN ('REVENUE_CORRECTION','COST_CORRECTION','CLIENT_COMPENSATION','SUPPLIER_RECOVERY','STOCK_RETURN')
    AND NEW.status::text='EXECUTED' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public."ClaimSettlement" s
      JOIN public."ClaimSettlementLine" sl ON sl."settlementId"=s.id
      JOIN crm_finance_guard.claim_settlement_authority_for(s.id) a ON true
      WHERE s."claimId"=NEW."claimId" AND s.status='EXECUTED' AND sl."claimLineId"=NEW.id
        AND a.actor_id=s."executedBy" AND a.command_key=s."executionCommandKey"
    ) THEN RAISE EXCEPTION 'CLAIM_FINANCIAL_LINE_EXECUTION_AUTHORITY_REQUIRED' USING ERRCODE='23514'; END IF;
  END IF;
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
  IF NEW.kind<>'REVENUE_CORRECTION' OR NEW."revenueRecognitionId" IS NULL THEN
    RAISE EXCEPTION 'CLAIM_FINANCIAL_EXECUTION_NOT_ENABLED' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM crm_finance_guard.claim_settlement_authority_for(NEW."settlementId") a
    JOIN public."ClaimSettlement" s ON s.id=a.settlement_id
    JOIN public."ClaimCase" c ON c.id=s."claimId"
    JOIN public."FinancialCommand" cmd ON cmd."idempotencyKey"=a.command_key
    JOIN public."RevenueRecognition" r ON r.id=NEW."revenueRecognitionId"
    WHERE a.settlement_id=NEW."settlementId" AND a.claim_id=NEW."claimId" AND a.project_id=c."projectId"
      AND a.command_key=NEW."commandKey"
      AND a.actor_id=cmd."actorId" AND a.snapshot_hash=s."requestHash" AND a.expected_version=s.version
      AND s.status='APPROVED' AND cmd.status='IN_PROGRESS' AND cmd."commandType"='CLAIM_SETTLEMENT_EXECUTE'
      AND cmd."scopeKind"='PROJECT' AND cmd."scopeId"=s.id
      AND a.business_date=NEW."businessDate" AND NEW."periodKey"::text=to_char(a.business_date,'YYYY-MM')
      AND r."entryType"='CORRECTION' AND r."claimSettlementLineId"=NEW."settlementLineId" AND r."projectId"=c."projectId"
      AND r."commandKey"=NEW."commandKey" AND r."amountKopecks"=-NEW."amountKopecks" AND r."correctionOfId" IS NOT NULL
  ) THEN RAISE EXCEPTION 'CLAIM_EFFECT_AUTHORITY_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.crm_claim_revenue_correction_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE o public."RevenueRecognition"%ROWTYPE; used numeric;
BEGIN
  IF NEW."entryType" NOT IN ('REVERSAL','CORRECTION') THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('crm-user-administration'));
  PERFORM public.financial_period_lock();
  SELECT * INTO o FROM public."RevenueRecognition" WHERE id=coalesce(NEW."correctionOfId",NEW."reversalOfId") FOR UPDATE;
  IF NOT FOUND THEN
    IF NEW."entryType"='REVERSAL' THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'CLAIM_CORRECTION_ORIGINAL_REQUIRED' USING ERRCODE='23514';
  END IF;
  SELECT coalesce(sum(-"amountKopecks"::numeric),0) INTO used FROM public."RevenueRecognition" WHERE "correctionOfId"=o.id;
  IF NEW."entryType"='REVERSAL' THEN
    IF used>0 THEN RAISE EXCEPTION 'ORIGINAL_PARTIALLY_CORRECTED' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF o."entryType"<>'ORIGINAL' OR o."amountKopecks"<=0 OR NEW."amountKopecks">=0
    OR ROW(o."projectId",o."acceptanceActId",o."allocationId",o."recognitionGeneration") IS DISTINCT FROM ROW(NEW."projectId",NEW."acceptanceActId",NEW."allocationId",NEW."recognitionGeneration")
    OR EXISTS(SELECT 1 FROM public."RevenueRecognition" WHERE "reversalOfId"=o.id) OR used-NEW."amountKopecks"::numeric>o."amountKopecks"
    THEN RAISE EXCEPTION 'CLAIM_CORRECTION_LIMIT_OR_SCOPE' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public."ClaimSettlementLine" l JOIN public."ClaimSettlement" s ON s.id=l."settlementId" JOIN public."ClaimCase" c ON c.id=s."claimId"
    WHERE l.id=NEW."claimSettlementLineId" AND l."lineKind"='REVENUE_CORRECTION' AND l.binding->>'originalRevenueRecognitionId'=o.id
      AND l."amountKopecks"=-NEW."amountKopecks"::numeric AND s.status='APPROVED' AND c."projectId"=o."projectId") THEN
    RAISE EXCEPTION 'CLAIM_CORRECTION_BINDING_INVALID' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM crm_finance_guard.claim_settlement_authority_for_command(NEW."commandKey") a
    JOIN public."ClaimSettlement" s ON s.id=a.settlement_id
    JOIN public."ClaimSettlementLine" sl ON sl.id=NEW."claimSettlementLineId" AND sl."settlementId"=s.id
    JOIN public."FinancialCommand" cmd ON cmd."idempotencyKey"=NEW."commandKey"
    WHERE s.id=a.settlement_id AND s.status='APPROVED' AND a.command_key=NEW."commandKey"
      AND a.actor_id=cmd."actorId" AND a.project_id=NEW."projectId"
      AND cmd.status='IN_PROGRESS' AND cmd."commandType"='CLAIM_SETTLEMENT_EXECUTE'
      AND cmd."projectId"=NEW."projectId" AND cmd."scopeId"=s.id
      AND a.expected_version=s.version AND a.snapshot_hash=s."requestHash"
      AND a.business_date=NEW."businessDate" AND a.business_date=NEW."businessDate"
      AND NEW."periodKey"::text=to_char(a.business_date,'YYYY-MM')
      AND sl."lineKind"='REVENUE_CORRECTION'
  ) THEN RAISE EXCEPTION 'CLAIM_FINANCIAL_EXECUTION_AUTHORITY_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.crm_claim_settlement_reconcile_settlement() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_status text;
BEGIN
  -- Deferred events can carry a tuple from an earlier UPDATE in the same
  -- transaction; always reconcile the current row state at COMMIT.
  SELECT status::text INTO v_status FROM public."ClaimSettlement" WHERE id=NEW.id;
  IF v_status IS NULL THEN RETURN NULL; END IF;
  IF v_status<>'EXECUTED' AND EXISTS (
    SELECT 1 FROM crm_finance_guard.claim_settlement_authority_for(NEW.id)
  ) THEN RAISE EXCEPTION 'CLAIM_EXECUTION_INCOMPLETE' USING ERRCODE='23514'; END IF;
  IF v_status='EXECUTED' THEN PERFORM public.crm_claim_settlement_execution_reconcile(NEW.id); END IF;
  RETURN NULL;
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

-- 3. The deferred reconciliation is SECURITY INVOKER and is invoked by trigger wrappers
-- running as the application role; runtime needs EXECUTE (it is read-only validation).
GRANT EXECUTE ON FUNCTION public.crm_claim_settlement_execution_reconcile(text),
  public.crm_claim_settlement_request_hash(text, integer, jsonb),
  public.crm_claim_settlement_bindings_guard(text) TO crm_finance_runtime;

-- 4. Minimal runtime privileges for the full-claim REVENUE_CORRECTION execute path.
GRANT SELECT ON public."ClaimCase", public."ClaimSettlement", public."ClaimSettlementLine", public."ClaimLine",
  public."ClaimEvent", public."ClaimFinancialEffect", public."AuditLog", public."ClaimSettlementFence",
  public."ProjectMember" TO crm_finance_runtime;

GRANT UPDATE ("settlementStatus", "version", "updatedAt", "id") ON public."ClaimCase" TO crm_finance_runtime;
GRANT UPDATE ("status", "version", "executedBy", "executedAt", "executionCommandKey", "updatedAt")
  ON public."ClaimSettlement" TO crm_finance_runtime;
GRANT UPDATE ("status", "updatedAt") ON public."ClaimLine" TO crm_finance_runtime;
GRANT UPDATE ("id") ON public."Project" TO crm_finance_runtime;
GRANT UPDATE ("id") ON public."RevenueRecognition" TO crm_finance_runtime;
GRANT UPDATE ("epoch") ON public."ClaimSettlementFence" TO crm_finance_runtime;

GRANT INSERT ON public."ClaimEvent", public."ClaimFinancialEffect", public."AuditLog", public."FinanceOutbox"
  TO crm_finance_runtime;

-- The live accountant revalidation inside the claim trigger needs these auth columns even
-- before the receipt cutover activates the broader runtime auth surface (never passwordHash).
GRANT SELECT ("id", "isActive", "deletedAt") ON public."User" TO crm_finance_runtime;
GRANT SELECT ("userId", "roleId") ON public."UserRole" TO crm_finance_runtime;
GRANT SELECT ("id", "code") ON public."Role" TO crm_finance_runtime;

COMMIT;
