-- FIN-D.3A execution guards and commit-time reconciliation.
-- Migrations 133-140 remain unchanged. Only REVENUE_CORRECTION is enabled by the pilot;
-- every other claim financial effect remains fail-closed.
BEGIN;

-- 1. Status contract for ClaimSettlement (enum values were committed in migration 141).
ALTER TABLE public."ClaimSettlement" DROP CONSTRAINT "ClaimSettlement_review_metadata_check";
ALTER TABLE public."ClaimSettlement" ADD CONSTRAINT "ClaimSettlement_review_metadata_check" CHECK (
  (status::text='SUBMITTED' AND version=1 AND "approvedBy" IS NULL AND "approvedAt" IS NULL AND "rejectedBy" IS NULL AND "rejectedAt" IS NULL AND reason IS NULL AND "voidedBy" IS NULL AND "voidedAt" IS NULL AND "voidReason" IS NULL AND "executedBy" IS NULL AND "executedAt" IS NULL AND "executionCommandKey" IS NULL)
  OR (status::text='APPROVED' AND version=2 AND "approvedBy" IS NOT NULL AND "approvedBy"<>"createdBy" AND "approvedAt" IS NOT NULL AND "approvedAt">="createdAt" AND "rejectedBy" IS NULL AND "rejectedAt" IS NULL AND "voidedBy" IS NULL AND "voidedAt" IS NULL AND "voidReason" IS NULL AND "executedBy" IS NULL AND "executedAt" IS NULL AND "executionCommandKey" IS NULL)
  OR (status::text='REJECTED' AND version=2 AND "rejectedBy" IS NOT NULL AND "rejectedBy"<>"createdBy" AND "rejectedAt" IS NOT NULL AND "rejectedAt">="createdAt" AND "approvedBy" IS NULL AND "approvedAt" IS NULL AND reason IS NOT NULL AND "voidedBy" IS NULL AND "voidedAt" IS NULL AND "voidReason" IS NULL AND "executedBy" IS NULL AND "executedAt" IS NULL AND "executionCommandKey" IS NULL)
  OR (status::text='VOIDED' AND version=3 AND "approvedBy" IS NOT NULL AND "approvedBy"<>"createdBy" AND "approvedAt" IS NOT NULL AND "approvedAt">="createdAt" AND "rejectedBy" IS NULL AND "rejectedAt" IS NULL AND "voidedBy" IS NOT NULL AND "voidedBy"<>"createdBy" AND "voidedAt" IS NOT NULL AND "voidedAt">="approvedAt" AND "voidReason" IS NOT NULL AND "executedBy" IS NULL AND "executedAt" IS NULL AND "executionCommandKey" IS NULL)
  OR (status::text='EXECUTED' AND version=3 AND "approvedBy" IS NOT NULL AND "approvedBy"<>"createdBy" AND "approvedAt" IS NOT NULL AND "approvedAt">="createdAt" AND "rejectedBy" IS NULL AND "rejectedAt" IS NULL AND "voidedBy" IS NULL AND "voidedAt" IS NULL AND "voidReason" IS NULL AND "executedBy" IS NOT NULL AND "executedBy"<>"approvedBy" AND "executedAt" IS NOT NULL AND "executedAt">="approvedAt" AND "executionCommandKey" IS NOT NULL AND length(btrim("executionCommandKey"))>0)
);

-- 2. ClaimSettlement header guard: add APPROVED -> EXECUTED with authority/command checks.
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
        LIMIT 1 FOR SHARE OF u,ur,r;
      IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_ACCOUNTANT_REQUIRED' USING ERRCODE='23514'; END IF;
      IF NOT EXISTS (
        SELECT 1 FROM crm_finance_guard.claim_settlement_authority a
        JOIN public."FinancialCommand" cmd ON cmd."idempotencyKey"=a.command_key
        WHERE a.settlement_id=NEW.id AND a.claim_id=NEW."claimId" AND a.project_id=p.id
          AND a.command_key=NEW."executionCommandKey" AND a.actor_id=NEW."executedBy"
          AND a.created_txid=txid_current() AND a.snapshot_hash=NEW."requestHash"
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

-- 3. ClaimCase guard: allow PENDING -> SETTLED only with a same-transaction executed settlement.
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
          JOIN crm_finance_guard.claim_settlement_authority a ON a.settlement_id=s.id
          WHERE s."claimId"=NEW.id AND s.status='EXECUTED' AND a.created_txid=txid_current()
            AND a.actor_id=s."executedBy" AND a.command_key=s."executionCommandKey" AND a.snapshot_hash=s."requestHash"
        )))
    THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_NOT_AVAILABLE' USING ERRCODE='23514'; END IF;
  NEW."mutationTxid":=txid_current();
  RETURN NEW;
END $$;

-- 4. ClaimLine guard: allow transition to EXECUTED only for the settlement executed in this transaction.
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
              JOIN crm_finance_guard.claim_settlement_authority a ON a.settlement_id=s.id
              WHERE s."claimId"=NEW."claimId" AND s.status='EXECUTED' AND sl."claimLineId"=NEW.id
                AND a.created_txid=txid_current() AND a.actor_id=s."executedBy" AND a.command_key=s."executionCommandKey"
            ))))
      OR claim_status IN ('CLOSED','REJECTED','CANCELLED') AND NEW.status=OLD.status
      THEN RAISE EXCEPTION 'CLAIM_LINE_IMMUTABLE' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;

-- 5. Financial line guard: EXECUTED is allowed only via the same-transaction executed settlement.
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
      JOIN crm_finance_guard.claim_settlement_authority a ON a.settlement_id=s.id
      WHERE s."claimId"=NEW."claimId" AND s.status='EXECUTED' AND sl."claimLineId"=NEW.id
        AND a.created_txid=txid_current() AND a.actor_id=s."executedBy" AND a.command_key=s."executionCommandKey"
    ) THEN RAISE EXCEPTION 'CLAIM_FINANCIAL_LINE_EXECUTION_AUTHORITY_REQUIRED' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;

-- 6. Claim commit guard: SETTLEMENT_EXECUTED event, EXECUTED lines and completeness.
CREATE OR REPLACE FUNCTION public.crm_claim_commit_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE e public."ClaimEvent"%ROWTYPE; expected_event text;
BEGIN
  SELECT * INTO e FROM public."ClaimEvent" WHERE "claimId"=NEW.id AND "claimVersion"=NEW.version;
  IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_EVENT_REQUIRED' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF e."eventType"<>'CREATED' OR e."fromStatus" IS NOT NULL OR e."actorId"<>NEW."createdBy"
      OR (NEW."settlementStatus"='PENDING') IS DISTINCT FROM EXISTS(SELECT 1 FROM public."ClaimLine" WHERE "claimId"=NEW.id)
      THEN RAISE EXCEPTION 'CLAIM_EVENT_MISMATCH' USING ERRCODE='23514'; END IF;
  ELSE
    IF e."fromStatus" IS DISTINCT FROM OLD."operationStatus" THEN RAISE EXCEPTION 'CLAIM_EVENT_MISMATCH' USING ERRCODE='23514'; END IF;
    IF NEW."operationStatus"<>OLD."operationStatus" THEN
      expected_event:=CASE NEW."operationStatus" WHEN 'IN_PROGRESS' THEN 'STARTED' ELSE NEW."operationStatus"::text END;
      IF e."eventType"::text<>expected_event OR NEW."operationStatus"='APPROVED' AND e."actorId"<>NEW."approvedBy"
        OR NEW."operationStatus"='CLOSED' AND e."actorId"<>NEW."closedBy"
        THEN RAISE EXCEPTION 'CLAIM_EVENT_MISMATCH' USING ERRCODE='23514'; END IF;
    ELSIF NEW."settlementStatus"='SETTLED' AND OLD."settlementStatus"<>'SETTLED' THEN
      IF e."eventType"::text<>'SETTLEMENT_EXECUTED' THEN RAISE EXCEPTION 'CLAIM_EVENT_MISMATCH' USING ERRCODE='23514'; END IF;
    ELSIF e."eventType" NOT IN ('UPDATED','ASSIGNED') THEN
      RAISE EXCEPTION 'CLAIM_EVENT_MISMATCH' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW."operationStatus"='DRAFT' AND (NEW."settlementStatus"='PENDING') IS DISTINCT FROM
      EXISTS(SELECT 1 FROM public."ClaimLine" WHERE "claimId"=NEW.id AND status='DRAFT')
    OR NEW."operationStatus"='APPROVED' AND EXISTS(SELECT 1 FROM public."ClaimLine" l WHERE l."claimId"=NEW.id AND (
      CASE WHEN l."lineKind"::text IN ('REVENUE_CORRECTION','COST_CORRECTION','CLIENT_COMPENSATION','SUPPLIER_RECOVERY','STOCK_RETURN')
        THEN l.status NOT IN ('DRAFT','EXECUTED','CANCELLED')
        ELSE l.status NOT IN ('APPROVED','EXECUTED','CANCELLED') END))
    OR NEW."operationStatus" IN ('REJECTED','CANCELLED') AND (NEW."settlementStatus"<>'NOT_REQUIRED'
      OR EXISTS(SELECT 1 FROM public."ClaimLine" WHERE "claimId"=NEW.id AND status<>'CANCELLED'))
    OR NEW."settlementStatus"='SETTLED' AND EXISTS(SELECT 1 FROM public."ClaimLine" WHERE "claimId"=NEW.id AND status NOT IN ('EXECUTED','CANCELLED'))
    THEN RAISE EXCEPTION 'CLAIM_LINE_STATUS_MISMATCH' USING ERRCODE='23514'; END IF;
  IF NEW."settlementStatus"='SETTLED' AND OLD."settlementStatus"<>'SETTLED' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public."ClaimSettlement" s
      WHERE s."claimId"=NEW.id AND s.status='EXECUTED' AND s."executedBy"=e."actorId"
        AND e."eventType"::text='SETTLEMENT_EXECUTED' AND e.payload->>'settlementId'=s.id
    ) THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_EVENT_REQUIRED' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NULL;
END $$;

-- 7. ClaimFinancialEffect guard: only REVENUE_CORRECTION via same-transaction authority.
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
    SELECT 1 FROM crm_finance_guard.claim_settlement_authority a
    JOIN public."ClaimSettlement" s ON s.id=a.settlement_id
    JOIN public."ClaimCase" c ON c.id=s."claimId"
    JOIN public."FinancialCommand" cmd ON cmd."idempotencyKey"=a.command_key
    JOIN public."RevenueRecognition" r ON r.id=NEW."revenueRecognitionId"
    WHERE a.settlement_id=NEW."settlementId" AND a.claim_id=NEW."claimId" AND a.project_id=c."projectId"
      AND a.command_key=NEW."commandKey" AND a.created_txid=txid_current()
      AND a.actor_id=cmd."actorId" AND a.snapshot_hash=s."requestHash" AND a.expected_version=s.version
      AND s.status='APPROVED' AND cmd.status='IN_PROGRESS' AND cmd."commandType"='CLAIM_SETTLEMENT_EXECUTE'
      AND cmd."scopeKind"='PROJECT' AND cmd."scopeId"=s.id
      AND a.business_date=NEW."businessDate" AND NEW."periodKey"::text=to_char(a.business_date,'YYYY-MM')
      AND r."entryType"='CORRECTION' AND r."claimSettlementLineId"=NEW."settlementLineId" AND r."projectId"=c."projectId"
      AND r."commandKey"=NEW."commandKey" AND r."amountKopecks"=-NEW."amountKopecks" AND r."correctionOfId" IS NOT NULL
  ) THEN RAISE EXCEPTION 'CLAIM_EFFECT_AUTHORITY_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

-- 8. Revenue correction guard: keep all 139/140 checks, allow only through the authority.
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
    SELECT 1 FROM crm_finance_guard.claim_settlement_authority a
    JOIN public."ClaimSettlement" s ON s.id=a.settlement_id
    JOIN public."ClaimSettlementLine" sl ON sl.id=NEW."claimSettlementLineId" AND sl."settlementId"=s.id
    JOIN public."FinancialCommand" cmd ON cmd."idempotencyKey"=NEW."commandKey"
    WHERE s.id=a.settlement_id AND s.status='APPROVED' AND a.command_key=NEW."commandKey"
      AND a.created_txid=txid_current() AND a.actor_id=cmd."actorId" AND a.project_id=NEW."projectId"
      AND cmd.status='IN_PROGRESS' AND cmd."commandType"='CLAIM_SETTLEMENT_EXECUTE'
      AND cmd."projectId"=NEW."projectId" AND cmd."scopeId"=s.id
      AND a.expected_version=s.version AND a.snapshot_hash=s."requestHash"
      AND a.business_date=NEW."businessDate" AND a.business_date=NEW."businessDate"
      AND NEW."periodKey"::text=to_char(a.business_date,'YYYY-MM')
      AND sl."lineKind"='REVENUE_CORRECTION'
  ) THEN RAISE EXCEPTION 'CLAIM_FINANCIAL_EXECUTION_AUTHORITY_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

-- 9. Commit-time reconciliation for FIN-D.3A executions.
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
  IF NOT EXISTS (SELECT 1 FROM public."FinanceOutbox" WHERE "dedupeKey"='claim-settlement-executed:'||s.id AND topic='CLAIM_SETTLEMENT_EXECUTED') THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_OUTBOX_MISSING' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public."AuditLog" WHERE "entityType"='claim_settlement' AND "entityId"=s.id AND action='claim_settlement_executed' AND "userId"=s."executedBy") THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_AUDIT_MISSING' USING ERRCODE='23514';
  END IF;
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
    SELECT 1 FROM crm_finance_guard.claim_settlement_authority a WHERE a.settlement_id=NEW.id AND a.created_txid=txid_current()
  ) THEN RAISE EXCEPTION 'CLAIM_EXECUTION_INCOMPLETE' USING ERRCODE='23514'; END IF;
  IF v_status='EXECUTED' THEN PERFORM public.crm_claim_settlement_execution_reconcile(NEW.id); END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.crm_claim_settlement_reconcile_command() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_settlement_id text; v_status text; v_type text;
BEGIN
  SELECT status::text, "commandType" INTO v_status, v_type FROM public."FinancialCommand" WHERE "idempotencyKey"=NEW."idempotencyKey";
  IF v_type IS NULL OR v_type<>'CLAIM_SETTLEMENT_EXECUTE' THEN RETURN NULL; END IF;
  IF v_status='IN_PROGRESS' THEN RAISE EXCEPTION 'CLAIM_EXECUTION_COMMAND_INCOMPLETE' USING ERRCODE='23514'; END IF;
  IF v_status='POSTED' THEN
    SELECT id INTO v_settlement_id FROM public."ClaimSettlement" WHERE "executionCommandKey"=NEW."idempotencyKey";
    IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_EXECUTION_SETTLEMENT_MISSING' USING ERRCODE='23514'; END IF;
    PERFORM public.crm_claim_settlement_execution_reconcile(v_settlement_id);
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.crm_claim_settlement_reconcile_effect() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public."ClaimSettlement" s WHERE s.id=NEW."settlementId" AND s.status='EXECUTED') THEN
    RAISE EXCEPTION 'CLAIM_EXECUTION_INCOMPLETE' USING ERRCODE='23514';
  END IF;
  PERFORM public.crm_claim_settlement_execution_reconcile(NEW."settlementId");
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER claim_settlement_execution_reconcile AFTER INSERT OR UPDATE ON public."ClaimSettlement"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.crm_claim_settlement_reconcile_settlement();
CREATE CONSTRAINT TRIGGER claim_execution_command_reconcile AFTER INSERT OR UPDATE ON public."FinancialCommand"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.crm_claim_settlement_reconcile_command();
CREATE CONSTRAINT TRIGGER claim_execution_effect_reconcile AFTER INSERT ON public."ClaimFinancialEffect"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.crm_claim_settlement_reconcile_effect();

REVOKE ALL ON FUNCTION public.crm_claim_settlement_header_guard(),public.crm_claim_case_guard(),
  public.crm_claim_line_guard(),public.crm_claim_line_financial_guard(),public.crm_claim_commit_guard(),
  public.crm_claim_financial_effect_guard(),public.crm_claim_revenue_correction_guard(),
  public.crm_claim_settlement_execution_reconcile(text),public.crm_claim_settlement_reconcile_settlement(),
  public.crm_claim_settlement_reconcile_command(),public.crm_claim_settlement_reconcile_effect()
  FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker,crm_trusted_session_issuer,
  crm_payment_receipt_guard,crm_identity_guard,crm_governance_guard,crm_governance_svc;

COMMIT;
