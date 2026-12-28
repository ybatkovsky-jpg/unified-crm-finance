-- FIN-D.2B authorization only; historical claim/ledger rows remain unchanged.
BEGIN;

CREATE TYPE public."ClaimSettlementProposalStatus" AS ENUM ('SUBMITTED','APPROVED','REJECTED','VOIDED');

CREATE TABLE public."ClaimSettlement" (
  id text PRIMARY KEY,
  "claimId" text NOT NULL REFERENCES public."ClaimCase"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "claimVersion" integer NOT NULL CHECK ("claimVersion">0),
  "idempotencyKey" text NOT NULL UNIQUE CHECK (char_length(btrim("idempotencyKey"))>0),
  "requestHash" text NOT NULL CHECK ("requestHash" ~ '^[0-9a-f]{64}$'),
  status public."ClaimSettlementProposalStatus" NOT NULL DEFAULT 'SUBMITTED',
  version integer NOT NULL DEFAULT 1 CHECK (version>0),
  "mutationTxid" bigint NOT NULL DEFAULT txid_current(),
  "createdBy" text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "approvedBy" text REFERENCES public."User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "approvedAt" timestamp(3),
  "rejectedBy" text REFERENCES public."User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "rejectedAt" timestamp(3),
  reason text CHECK (reason IS NULL OR char_length(btrim(reason))>0),
  "voidedBy" text REFERENCES public."User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "voidedAt" timestamp(3),
  "voidReason" text CHECK ("voidReason" IS NULL OR char_length(btrim("voidReason"))>0),
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamp(3) NOT NULL,
  CONSTRAINT "ClaimSettlement_review_metadata_check" CHECK (
    (status='SUBMITTED' AND version=1 AND "approvedBy" IS NULL AND "approvedAt" IS NULL AND "rejectedBy" IS NULL AND "rejectedAt" IS NULL AND reason IS NULL AND "voidedBy" IS NULL AND "voidedAt" IS NULL AND "voidReason" IS NULL)
    OR (status='APPROVED' AND version=2 AND "approvedBy" IS NOT NULL AND "approvedBy"<>"createdBy" AND "approvedAt" IS NOT NULL AND "approvedAt">="createdAt" AND "rejectedBy" IS NULL AND "rejectedAt" IS NULL AND "voidedBy" IS NULL AND "voidedAt" IS NULL AND "voidReason" IS NULL)
    OR (status='REJECTED' AND version=2 AND "rejectedBy" IS NOT NULL AND "rejectedBy"<>"createdBy" AND "rejectedAt" IS NOT NULL AND "rejectedAt">="createdAt" AND "approvedBy" IS NULL AND "approvedAt" IS NULL AND reason IS NOT NULL AND "voidedBy" IS NULL AND "voidedAt" IS NULL AND "voidReason" IS NULL)
    OR (status='VOIDED' AND version=3 AND "approvedBy" IS NOT NULL AND "approvedBy"<>"createdBy" AND "approvedAt" IS NOT NULL AND "approvedAt">="createdAt" AND "rejectedBy" IS NULL AND "rejectedAt" IS NULL AND "voidedBy" IS NOT NULL AND "voidedBy"<>"createdBy" AND "voidedAt" IS NOT NULL AND "voidedAt">="approvedAt" AND "voidReason" IS NOT NULL)
  ),
  CONSTRAINT "ClaimSettlement_timestamps_check" CHECK ("updatedAt">="createdAt")
);
CREATE INDEX "ClaimSettlement_claimId_status_idx" ON public."ClaimSettlement"("claimId",status);
-- Prisma does not represent partial unique indexes; keep this migration-owned invariant.
CREATE UNIQUE INDEX "ClaimSettlement_one_live_claim" ON public."ClaimSettlement"("claimId") WHERE status IN ('SUBMITTED','APPROVED');

CREATE TABLE public."ClaimSettlementLine" (
  id text PRIMARY KEY,
  "settlementId" text NOT NULL REFERENCES public."ClaimSettlement"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "claimLineId" text NOT NULL REFERENCES public."ClaimLine"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "lineKind" public."ClaimLineKind" NOT NULL,
  "amountKopecks" bigint NOT NULL CHECK ("amountKopecks">0),
  binding jsonb NOT NULL CHECK (jsonb_typeof(binding)='object'),
  CONSTRAINT "ClaimSettlementLine_settlementId_claimLineId_key" UNIQUE ("settlementId","claimLineId")
);
CREATE INDEX "ClaimSettlementLine_claimLineId_idx" ON public."ClaimSettlementLine"("claimLineId");

-- A write conflict on this row also protects REPEATABLE READ transactions, in
-- which a fresh SELECT alone cannot see a proposal committed after the snapshot.
CREATE TABLE public."ClaimSettlementFence" (
  "projectId" text PRIMARY KEY REFERENCES public."Project"(id) ON DELETE CASCADE ON UPDATE RESTRICT,
  epoch bigint NOT NULL DEFAULT 0
);
INSERT INTO public."ClaimSettlementFence"("projectId") SELECT id FROM public."Project";

CREATE FUNCTION public.crm_claim_settlement_fence_init() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  INSERT INTO public."ClaimSettlementFence"("projectId") VALUES(NEW.id);
  RETURN NEW;
END $$;
CREATE TRIGGER claim_settlement_fence_init AFTER INSERT ON public."Project"
  FOR EACH ROW EXECUTE FUNCTION public.crm_claim_settlement_fence_init();

CREATE FUNCTION public.crm_claim_settlement_cancel_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NEW."operationStatus"='CANCELLED' AND OLD."operationStatus" IS DISTINCT FROM 'CANCELLED' THEN
    UPDATE public."ClaimSettlementFence" SET epoch=epoch+1 WHERE "projectId"=NEW."projectId";
    IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_FENCE_MISSING' USING ERRCODE='23514'; END IF;
    IF EXISTS(SELECT 1 FROM public."ClaimSettlement" s WHERE s."claimId"=NEW.id AND s.status IN ('SUBMITTED','APPROVED')) THEN
      RAISE EXCEPTION 'CLAIM_SETTLEMENT_LIVE_CANCEL_FORBIDDEN' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER claim_settlement_cancel_guard BEFORE UPDATE ON public."ClaimCase"
  FOR EACH ROW EXECUTE FUNCTION public.crm_claim_settlement_cancel_guard();

CREATE FUNCTION public.crm_claim_settlement_project_delete_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF OLD."deletedAt" IS NULL AND NEW."deletedAt" IS NOT NULL THEN
    UPDATE public."ClaimSettlementFence" SET epoch=epoch+1 WHERE "projectId"=NEW.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_FENCE_MISSING' USING ERRCODE='23514'; END IF;
    IF EXISTS(SELECT 1 FROM public."ClaimSettlement" s JOIN public."ClaimCase" c ON c.id=s."claimId"
      WHERE c."projectId"=NEW.id AND s.status IN ('SUBMITTED','APPROVED')) THEN
      RAISE EXCEPTION 'CLAIM_SETTLEMENT_LIVE_PROJECT_DELETE_FORBIDDEN' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER claim_settlement_project_delete_guard BEFORE UPDATE ON public."Project"
  FOR EACH ROW EXECUTE FUNCTION public.crm_claim_settlement_project_delete_guard();

CREATE FUNCTION public.crm_claim_settlement_header_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE c public."ClaimCase"%ROWTYPE; p public."Project"%ROWTYPE; reviewer text;
BEGIN
  -- Follow the application lock order (U0, F3, project, claim); the proposal row is
  -- already locked by UPDATE when called by raw SQL.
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
    -- Same global and scoped operational roles as the claim service, plus accountant.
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
    IF NOT ((OLD.status='SUBMITTED' AND NEW.status IN ('APPROVED','REJECTED')) OR (OLD.status='APPROVED' AND NEW.status='VOIDED')) OR NEW.version<>OLD.version+1
      OR ROW(NEW.id,NEW."claimId",NEW."claimVersion",NEW."idempotencyKey",NEW."requestHash",NEW."createdBy",NEW."createdAt",NEW."mutationTxid")
         IS DISTINCT FROM ROW(OLD.id,OLD."claimId",OLD."claimVersion",OLD."idempotencyKey",OLD."requestHash",OLD."createdBy",OLD."createdAt",OLD."mutationTxid")
      THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_REVIEW_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
    IF NEW.status='VOIDED' AND ROW(NEW."approvedBy",NEW."approvedAt",NEW."rejectedBy",NEW."rejectedAt",NEW.reason)
      IS DISTINCT FROM ROW(OLD."approvedBy",OLD."approvedAt",OLD."rejectedBy",OLD."rejectedAt",OLD.reason) THEN
      RAISE EXCEPTION 'CLAIM_SETTLEMENT_REVIEW_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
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
CREATE TRIGGER claim_settlement_header_guard BEFORE INSERT OR UPDATE ON public."ClaimSettlement"
  FOR EACH ROW EXECUTE FUNCTION public.crm_claim_settlement_header_guard();

CREATE FUNCTION public.crm_claim_settlement_line_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE s public."ClaimSettlement"%ROWTYPE; l public."ClaimLine"%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public."ClaimSettlement" WHERE id=NEW."settlementId";
  IF NOT FOUND OR s.status<>'SUBMITTED' OR s."mutationTxid" IS DISTINCT FROM txid_current() THEN
    RAISE EXCEPTION 'CLAIM_SETTLEMENT_SNAPSHOT_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  SELECT * INTO l FROM public."ClaimLine" WHERE id=NEW."claimLineId";
  IF NOT FOUND OR l."claimId"<>s."claimId" OR l.status='CANCELLED'
     OR l."lineKind"<>NEW."lineKind" OR l."amountKopecks"<>NEW."amountKopecks" THEN
    RAISE EXCEPTION 'CLAIM_SETTLEMENT_LINE_MISMATCH' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER claim_settlement_line_guard BEFORE INSERT ON public."ClaimSettlementLine"
  FOR EACH ROW EXECUTE FUNCTION public.crm_claim_settlement_line_guard();

-- Canonical request identity shared by the API replay check and the deferred DB
-- guard; ordering uses the C collation rather than locale-dependent ordering.
CREATE FUNCTION public.crm_claim_settlement_request_hash(p_claim_id text,p_claim_version integer,p_lines jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT encode(public.digest(convert_to(jsonb_build_object('claimId',p_claim_id,'expectedClaimVersion',p_claim_version,'lines',
    coalesce(jsonb_agg(jsonb_build_object('claimLineId',item->>'claimLineId','binding',item->'binding') ORDER BY (item->>'claimLineId') COLLATE "C"),'[]'::jsonb))::text,'UTF8'),'sha256'),'hex')
  FROM jsonb_array_elements(p_lines) AS items(item)
$$;

-- Check the exact source contract at submission and again at approval. These
-- reads authorize a proposal only. The future posting transaction must lock and
-- recheck sources against their then-current balances before executing effects.
CREATE FUNCTION public.crm_claim_settlement_bindings_guard(p_settlement_id text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE c public."ClaimCase"%ROWTYPE; l public."ClaimSettlementLine"%ROWTYPE;
  b jsonb; required_keys text[]; optional_keys text[]; allocation text;
  q bigint; lot_q bigint; lot_v bigint; total record; source_limit numeric;
  refund_binding jsonb; refund_credit public."FinanceCredit"%ROWTYPE; refund_stage public."ProjectPayment"%ROWTYPE;
  stage_id text; refund_credit_amount numeric; release_amount numeric; direct_amount numeric; applied_amount numeric;
BEGIN
  SELECT c0.* INTO STRICT c FROM public."ClaimCase" c0 JOIN public."ClaimSettlement" s ON s."claimId"=c0.id WHERE s.id=p_settlement_id;
  FOR l IN SELECT * FROM public."ClaimSettlementLine" WHERE "settlementId"=p_settlement_id ORDER BY "claimLineId" LOOP
    b:=l.binding;
    IF EXISTS(SELECT 1 FROM jsonb_each(b) k WHERE jsonb_typeof(k.value)<>'string'
      OR char_length(k.value#>>'{}') NOT BETWEEN 1 AND 128 OR btrim(k.value#>>'{}')<>(k.value#>>'{}') OR btrim(k.value#>>'{}')='') THEN
      RAISE EXCEPTION 'CLAIM_SETTLEMENT_BINDING_INVALID' USING ERRCODE='23514';
    END IF;
    required_keys:=ARRAY[]::text[]; optional_keys:=ARRAY[]::text[]; allocation:=NULL;
    CASE l."lineKind"
      WHEN 'ADDITIONAL_MATERIAL' THEN
        optional_keys:=ARRAY['allocationId']; allocation:=b->>'allocationId';
        IF b->>'sourceMode'='WIP_CONSUMPTION' THEN required_keys:=ARRAY['sourceMode','sourceIssueMovementId','quantityMicros'];
        ELSIF b->>'sourceMode'='CLAIM_COST' THEN required_keys:=ARRAY['sourceMode'];
        ELSE RAISE EXCEPTION 'CLAIM_SETTLEMENT_BINDING_INVALID' USING ERRCODE='23514'; END IF;
      WHEN 'ADDITIONAL_PRODUCTION' THEN optional_keys:=ARRAY['allocationId']; allocation:=b->>'allocationId';
      WHEN 'ADDITIONAL_DELIVERY' THEN optional_keys:=ARRAY['allocationId']; allocation:=b->>'allocationId';
      WHEN 'ADDITIONAL_INSTALLATION' THEN optional_keys:=ARRAY['allocationId']; allocation:=b->>'allocationId';
      WHEN 'REVENUE_CORRECTION' THEN required_keys:=ARRAY['originalRevenueRecognitionId'];
      WHEN 'COST_CORRECTION' THEN
        required_keys:=ARRAY['originalCostRecognitionId']; optional_keys:=ARRAY['compensationCashDocumentId','compensationClaimLineId'];
        IF (b ? 'compensationCashDocumentId')=(b ? 'compensationClaimLineId') THEN
          RAISE EXCEPTION 'CLAIM_SETTLEMENT_BINDING_INVALID' USING ERRCODE='23514'; END IF;
      WHEN 'CLIENT_COMPENSATION' THEN required_keys:=ARRAY['approvalRequestId'];
      WHEN 'SUPPLIER_RECOVERY' THEN required_keys:=ARRAY['creditId'];
      WHEN 'STOCK_RETURN' THEN required_keys:=ARRAY['sourceIssueMovementId','quantityMicros'];
    END CASE;
    IF NOT (b ?& required_keys) OR b-(required_keys||optional_keys)<>'{}'::jsonb THEN
      RAISE EXCEPTION 'CLAIM_SETTLEMENT_BINDING_INVALID' USING ERRCODE='23514'; END IF;

    IF l."lineKind"='REVENUE_CORRECTION' AND NOT EXISTS(SELECT 1 FROM public."RevenueRecognition" r
      WHERE r.id=b->>'originalRevenueRecognitionId' AND r."entryType"='ORIGINAL' AND r."projectId"=c."projectId"
        AND (c."acceptanceActId" IS NULL OR r."acceptanceActId"=c."acceptanceActId") AND r."amountKopecks">=l."amountKopecks"
        AND NOT EXISTS(SELECT 1 FROM public."RevenueRecognition" rev WHERE rev."reversalOfId"=r.id)) THEN
      RAISE EXCEPTION 'CLAIM_SETTLEMENT_REVENUE_SOURCE_INVALID' USING ERRCODE='23514'; END IF;
    IF l."lineKind"='COST_CORRECTION' THEN
      SELECT r."allocationId" INTO allocation FROM public."CostRecognition" r
      WHERE r.id=b->>'originalCostRecognitionId' AND r."entryType"='ORIGINAL' AND r."projectId"=c."projectId"
        AND r."amountKopecks">=l."amountKopecks" AND NOT EXISTS(SELECT 1 FROM public."CostRecognition" rev WHERE rev."reversalOfId"=r.id);
      IF NOT FOUND THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_COST_SOURCE_INVALID' USING ERRCODE='23514'; END IF;
      IF b ? 'compensationCashDocumentId' THEN
        IF NOT EXISTS(SELECT 1 FROM public."FinanceCashDocument" d WHERE d.id=b->>'compensationCashDocumentId'
          AND d.kind='SUPPLIER_REFUND' AND d."projectId"=c."projectId" AND d."amountKopecks">=l."amountKopecks") THEN
          RAISE EXCEPTION 'CLAIM_SETTLEMENT_COMPENSATION_SOURCE_INVALID' USING ERRCODE='23514'; END IF;
      ELSIF NOT EXISTS(SELECT 1 FROM public."ClaimSettlementLine" x WHERE x."settlementId"=p_settlement_id
        AND x."claimLineId"=b->>'compensationClaimLineId' AND x."lineKind"='SUPPLIER_RECOVERY' AND x."amountKopecks">=l."amountKopecks") THEN
        RAISE EXCEPTION 'CLAIM_SETTLEMENT_COMPENSATION_SOURCE_INVALID' USING ERRCODE='23514'; END IF;
    END IF;
    IF allocation IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public."AcceptanceAllocation" aa JOIN public."AcceptanceAct" act ON act.id=aa."acceptanceActId"
      WHERE aa.id=allocation AND act."projectId"=c."projectId" AND (c."acceptanceActId" IS NULL OR aa."acceptanceActId"=c."acceptanceActId")) THEN
      RAISE EXCEPTION 'CLAIM_SETTLEMENT_ALLOCATION_INVALID' USING ERRCODE='23514'; END IF;
    IF l."lineKind"='CLIENT_COMPENSATION' AND NOT EXISTS(SELECT 1 FROM public."ApprovalRequest" a
      JOIN public."Project" p ON p.id=a."projectId" JOIN public."Contact" contact ON contact.id=p."contactId"
      JOIN public."User" u ON u.id=a."decidedBy" JOIN public."UserRole" ur ON ur."userId"=u.id JOIN public."Role" r ON r.id=ur."roleId"
      WHERE a.id=b->>'approvalRequestId' AND a.type='client_refund' AND a.status='approved' AND a."consumedAt" IS NULL
        AND a."projectId"=c."projectId" AND a."entityId"=c."projectId" AND a."counterpartyId" IS NULL AND a."requestedBy"<>a."decidedBy"
        AND a.amount*100=l."amountKopecks" AND r.code='director' AND u."isActive" AND u."deletedAt" IS NULL
        AND p."deletedAt" IS NULL AND contact."deletedAt" IS NULL AND contact.id=c."contactId"
        AND a.binding->>'kind'='client_refund' AND a.binding->>'projectId'=c."projectId"
        AND a.binding->'amountKopecks'=to_jsonb(l."amountKopecks") AND a.binding->'recipient'->>'contactId'=contact.id
        AND public.finance_client_refund_recipient_valid(c."projectId",a.binding->'recipient')
        AND public.finance_client_refund_binding_valid(a.binding,c."projectId",a.amount)
        AND a."paymentFingerprint"=crm_finance_guard.refund_binding_fingerprint(a.binding)) THEN
      RAISE EXCEPTION 'CLAIM_SETTLEMENT_REFUND_APPROVAL_INVALID' USING ERRCODE='23514'; END IF;
    IF l."lineKind"='CLIENT_COMPENSATION' THEN
      SELECT a.binding INTO STRICT refund_binding FROM public."ApprovalRequest" a WHERE a.id=b->>'approvalRequestId';
      IF refund_binding->>'version'='2' THEN
        refund_credit_amount:=(refund_binding->>'creditRefundKopecks')::numeric;
        SELECT coalesce(sum((item->>'amountKopecks')::numeric),0) INTO release_amount FROM jsonb_array_elements(refund_binding->'releases') item;
        FOR stage_id IN SELECT DISTINCT item->>'stageId' FROM jsonb_array_elements((refund_binding->'releases')||(refund_binding->'directRefunds')) item LOOP
          SELECT * INTO refund_stage FROM public."ProjectPayment" WHERE id=stage_id AND "projectId"=c."projectId";
          IF NOT FOUND OR refund_stage."receivedAmount"<0 OR refund_stage."receivedAmount">refund_stage."plannedAmount" THEN
            RAISE EXCEPTION 'CLAIM_SETTLEMENT_REFUND_APPROVAL_INVALID' USING ERRCODE='23514'; END IF;
          SELECT coalesce(sum((item->>'amountKopecks')::numeric),0) INTO direct_amount FROM jsonb_array_elements(refund_binding->'directRefunds') item WHERE item->>'stageId'=stage_id;
          IF direct_amount>refund_stage."receivedAmount"*100 THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_REFUND_APPROVAL_INVALID' USING ERRCODE='23514'; END IF;
          SELECT coalesce(sum((item->>'amountKopecks')::numeric),0) INTO applied_amount FROM jsonb_array_elements(refund_binding->'releases') item WHERE item->>'stageId'=stage_id;
          IF applied_amount>(SELECT coalesce(sum(CASE WHEN kind='OFFSET' THEN "amountKopecks" ELSE -"amountKopecks" END),0) FROM public."FinanceCreditMovement"
              WHERE "creditId"=refund_binding->>'creditId' AND "targetPaymentId"=stage_id AND "targetType"='PAYMENT_STAGE' AND kind IN ('OFFSET','RELEASE')) THEN
            RAISE EXCEPTION 'CLAIM_SETTLEMENT_REFUND_APPROVAL_INVALID' USING ERRCODE='23514'; END IF;
        END LOOP;
      ELSE
        refund_credit_amount:=l."amountKopecks"; release_amount:=0;
      END IF;
      IF refund_credit_amount>0 THEN
        SELECT * INTO refund_credit FROM public."FinanceCredit" WHERE id=refund_binding->>'creditId';
        IF NOT FOUND OR refund_credit.kind<>'CLIENT_OVERPAYMENT' OR refund_credit."projectId"<>c."projectId" OR refund_credit."counterpartyId" IS NOT NULL
          OR refund_credit."sourceCashDocumentId" IS DISTINCT FROM refund_binding->>'sourceCashDocumentId'
          OR (coalesce(refund_binding->>'version','1')<>'2' AND refund_credit.status='CLOSED')
          OR release_amount<>greatest(0,refund_credit_amount-refund_credit."remainingKopecks")
          OR refund_credit."remainingKopecks"+release_amount-refund_credit_amount NOT BETWEEN 0 AND refund_credit."originalKopecks" THEN
          RAISE EXCEPTION 'CLAIM_SETTLEMENT_REFUND_APPROVAL_INVALID' USING ERRCODE='23514'; END IF;
      END IF;
    END IF;
    IF l."lineKind"='SUPPLIER_RECOVERY' AND NOT EXISTS(SELECT 1 FROM public."FinanceCredit" cr WHERE cr.id=b->>'creditId'
      AND cr.kind='SUPPLIER_ADVANCE' AND cr."projectId"=c."projectId" AND cr.status='OPEN' AND cr."remainingKopecks">=l."amountKopecks") THEN
      RAISE EXCEPTION 'CLAIM_SETTLEMENT_SUPPLIER_CREDIT_INVALID' USING ERRCODE='23514'; END IF;
    IF b ? 'sourceIssueMovementId' THEN
      IF b->>'quantityMicros' !~ '^[1-9][0-9]{0,17}$' THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_WIP_SOURCE_INVALID' USING ERRCODE='23514'; END IF;
      q:=(b->>'quantityMicros')::bigint;
      SELECT w."remainingQuantityMicros",w."remainingValueKopecks" INTO lot_q,lot_v FROM public."WorkshopWipLot" w
      JOIN public."WorkshopWipMovement" m ON m.id=w."sourceIssueMovementId"
      WHERE w."sourceIssueMovementId"=b->>'sourceIssueMovementId' AND m."projectId"=c."projectId" AND m.kind='ISSUE_TO_WORKSHOP';
      IF NOT FOUND OR q>lot_q OR lot_q<=0 OR lot_v<0 OR l."amountKopecks"<>(CASE WHEN q=lot_q THEN lot_v::numeric
        ELSE floor((lot_v::numeric*q+floor(lot_q::numeric/2))/lot_q) END) THEN
        RAISE EXCEPTION 'CLAIM_SETTLEMENT_WIP_SOURCE_INVALID' USING ERRCODE='23514'; END IF;
    END IF;
  END LOOP;

  IF EXISTS(SELECT 1 FROM public."ClaimSettlementLine" s WHERE s."settlementId"=p_settlement_id AND s.binding ? 'approvalRequestId'
       GROUP BY s.binding->>'approvalRequestId' HAVING count(*)>1)
    OR EXISTS(SELECT 1 FROM public."ClaimSettlementLine" s WHERE s."settlementId"=p_settlement_id AND s.binding ? 'sourceIssueMovementId'
       GROUP BY s.binding->>'sourceIssueMovementId' HAVING count(*)>1) THEN
    RAISE EXCEPTION 'CLAIM_SETTLEMENT_SOURCE_DUPLICATE' USING ERRCODE='23514'; END IF;
  FOR total IN SELECT k.key AS field,k.value AS source,sum(s."amountKopecks"::numeric) AS amount
    FROM public."ClaimSettlementLine" s CROSS JOIN LATERAL jsonb_each_text(s.binding) k
    WHERE s."settlementId"=p_settlement_id AND k.key IN ('originalRevenueRecognitionId','originalCostRecognitionId','compensationCashDocumentId','compensationClaimLineId','creditId')
    GROUP BY k.key,k.value LOOP
    source_limit:=NULL;
    CASE total.field
      WHEN 'originalRevenueRecognitionId' THEN SELECT "amountKopecks" INTO source_limit FROM public."RevenueRecognition" WHERE id=total.source;
      WHEN 'originalCostRecognitionId' THEN SELECT "amountKopecks" INTO source_limit FROM public."CostRecognition" WHERE id=total.source;
      WHEN 'compensationCashDocumentId' THEN SELECT "amountKopecks" INTO source_limit FROM public."FinanceCashDocument" WHERE id=total.source;
      WHEN 'compensationClaimLineId' THEN SELECT "amountKopecks" INTO source_limit FROM public."ClaimSettlementLine" WHERE "settlementId"=p_settlement_id AND "claimLineId"=total.source;
      WHEN 'creditId' THEN SELECT "remainingKopecks" INTO source_limit FROM public."FinanceCredit" WHERE id=total.source;
    END CASE;
    IF source_limit IS NULL OR total.amount>source_limit THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_SOURCE_AGGREGATE_EXCEEDED' USING ERRCODE='23514'; END IF;
  END LOOP;
END $$;

CREATE FUNCTION public.crm_claim_settlement_complete_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE fingerprint text;
BEGIN
  -- A proposal binds the entire current non-cancelled operational line set,
  -- including a legacy financial line whose recorded state is APPROVED.
  IF NOT EXISTS(SELECT 1 FROM public."ClaimSettlementLine" WHERE "settlementId"=NEW.id)
     OR EXISTS(SELECT 1 FROM public."ClaimLine" l WHERE l."claimId"=NEW."claimId" AND l.status<>'CANCELLED'
       AND NOT EXISTS(SELECT 1 FROM public."ClaimSettlementLine" s WHERE s."settlementId"=NEW.id AND s."claimLineId"=l.id))
     OR EXISTS(SELECT 1 FROM public."ClaimSettlementLine" s JOIN public."ClaimLine" l ON l.id=s."claimLineId"
       WHERE s."settlementId"=NEW.id AND (l."claimId"<>NEW."claimId" OR l.status='CANCELLED'
         OR l."lineKind"<>s."lineKind" OR l."amountKopecks"<>s."amountKopecks"))
    THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_SNAPSHOT_INCOMPLETE' USING ERRCODE='23514'; END IF;
  SELECT public.crm_claim_settlement_request_hash(NEW."claimId",NEW."claimVersion",jsonb_agg(jsonb_build_object('claimLineId',s."claimLineId",'binding',s.binding))) INTO fingerprint
    FROM public."ClaimSettlementLine" s WHERE s."settlementId"=NEW.id;
  IF fingerprint IS DISTINCT FROM NEW."requestHash" THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_REQUEST_HASH_MISMATCH' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' OR NEW.status='APPROVED' THEN PERFORM public.crm_claim_settlement_bindings_guard(NEW.id); END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER claim_settlement_snapshot_complete AFTER INSERT OR UPDATE ON public."ClaimSettlement"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.crm_claim_settlement_complete_guard();

CREATE TRIGGER claim_settlement_no_delete BEFORE DELETE ON public."ClaimSettlement"
  FOR EACH ROW EXECUTE FUNCTION public.crm_claim_mutation_blocked();
CREATE TRIGGER claim_settlement_no_truncate BEFORE TRUNCATE ON public."ClaimSettlement"
  FOR EACH STATEMENT EXECUTE FUNCTION public.crm_claim_mutation_blocked();
CREATE TRIGGER claim_settlement_line_no_update_delete BEFORE UPDATE OR DELETE ON public."ClaimSettlementLine"
  FOR EACH ROW EXECUTE FUNCTION public.crm_claim_mutation_blocked();
CREATE TRIGGER claim_settlement_line_no_truncate BEFORE TRUNCATE ON public."ClaimSettlementLine"
  FOR EACH STATEMENT EXECUTE FUNCTION public.crm_claim_mutation_blocked();
CREATE TRIGGER claim_settlement_fence_no_truncate BEFORE TRUNCATE ON public."ClaimSettlementFence"
  FOR EACH STATEMENT EXECUTE FUNCTION public.crm_claim_mutation_blocked();

REVOKE ALL ON TABLE public."ClaimSettlement",public."ClaimSettlementLine",public."ClaimSettlementFence"
  FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker,crm_trusted_session_issuer,
  crm_payment_receipt_guard,crm_identity_guard,crm_governance_guard,crm_governance_svc;
REVOKE ALL ON FUNCTION public.crm_claim_settlement_fence_init(),public.crm_claim_settlement_cancel_guard(),
  public.crm_claim_settlement_header_guard(),public.crm_claim_settlement_line_guard(),public.crm_claim_settlement_complete_guard(),
  public.crm_claim_settlement_project_delete_guard(),public.crm_claim_settlement_bindings_guard(text),public.crm_claim_settlement_request_hash(text,integer,jsonb)
  FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker,crm_trusted_session_issuer,
  crm_payment_receipt_guard,crm_identity_guard,crm_governance_guard,crm_governance_svc;
COMMIT;
