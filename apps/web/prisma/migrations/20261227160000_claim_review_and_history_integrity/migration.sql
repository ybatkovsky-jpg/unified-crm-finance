-- FIN-D.2A remediation-2. Forward migration: director-only review, reject independence,
-- and separation of operational line approval from future financial authorization.
-- Migrations 133/134 and already written ClaimEvent rows remain immutable.
BEGIN;

CREATE FUNCTION public.crm_claim_case_review_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NEW."operationStatus"='APPROVED' AND OLD."operationStatus" IS DISTINCT FROM 'APPROVED' THEN
    IF NEW."approvedBy" IS NULL OR NEW."approvedBy"=NEW."createdBy"
      OR NOT EXISTS(SELECT 1 FROM public."User" u JOIN public."UserRole" ur ON ur."userId"=u.id
        JOIN public."Role" r ON r.id=ur."roleId" WHERE u.id=NEW."approvedBy"
        AND u."isActive" AND u."deletedAt" IS NULL AND r.code='director')
      THEN RAISE EXCEPTION 'CLAIM_REVIEW_DIRECTOR_REQUIRED' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER claim_case_review_guard BEFORE UPDATE ON public."ClaimCase"
  FOR EACH ROW EXECUTE FUNCTION public.crm_claim_case_review_guard();

CREATE FUNCTION public.crm_claim_event_review_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE creator text;
BEGIN
  IF NEW."eventType" IN ('APPROVED','REJECTED') THEN
    SELECT "createdBy" INTO creator FROM public."ClaimCase" WHERE id=NEW."claimId";
    IF creator IS NULL OR NEW."actorId"=creator
      OR NOT EXISTS(SELECT 1 FROM public."User" u JOIN public."UserRole" ur ON ur."userId"=u.id
        JOIN public."Role" r ON r.id=ur."roleId" WHERE u.id=NEW."actorId"
        AND u."isActive" AND u."deletedAt" IS NULL AND r.code='director')
      THEN RAISE EXCEPTION 'CLAIM_REVIEWER_INDEPENDENCE_REQUIRED' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER claim_event_review_guard BEFORE INSERT ON public."ClaimEvent"
  FOR EACH ROW EXECUTE FUNCTION public.crm_claim_event_review_guard();

-- Operational approval may approve ADDITIONAL_* lines. Financial correction/compensation
-- kinds stay DRAFT until the separately authorized FIN-D.2B financial resolution.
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
    ELSIF e."eventType" NOT IN ('UPDATED','ASSIGNED') THEN RAISE EXCEPTION 'CLAIM_EVENT_MISMATCH' USING ERRCODE='23514'; END IF;
  END IF;
  IF NEW."operationStatus"='DRAFT' AND (NEW."settlementStatus"='PENDING') IS DISTINCT FROM
      EXISTS(SELECT 1 FROM public."ClaimLine" WHERE "claimId"=NEW.id AND status='DRAFT')
    OR NEW."operationStatus"='APPROVED' AND EXISTS(SELECT 1 FROM public."ClaimLine" l WHERE l."claimId"=NEW.id AND (
      CASE WHEN l."lineKind"::text IN ('REVENUE_CORRECTION','COST_CORRECTION','CLIENT_COMPENSATION','SUPPLIER_RECOVERY','STOCK_RETURN')
        THEN l.status NOT IN ('DRAFT','CANCELLED')
        ELSE l.status NOT IN ('APPROVED','CANCELLED') END))
    OR NEW."operationStatus" IN ('REJECTED','CANCELLED') AND (NEW."settlementStatus"<>'NOT_REQUIRED'
      OR EXISTS(SELECT 1 FROM public."ClaimLine" WHERE "claimId"=NEW.id AND status<>'CANCELLED'))
    THEN RAISE EXCEPTION 'CLAIM_LINE_STATUS_MISMATCH' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION public.crm_claim_line_financial_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NEW."lineKind"::text IN ('REVENUE_CORRECTION','COST_CORRECTION','CLIENT_COMPENSATION','SUPPLIER_RECOVERY','STOCK_RETURN')
    AND NEW.status::text IN ('APPROVED','EXECUTED') THEN
    RAISE EXCEPTION 'CLAIM_FINANCIAL_LINE_APPROVAL_REQUIRES_D2B' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER claim_line_financial_guard BEFORE INSERT OR UPDATE ON public."ClaimLine"
  FOR EACH ROW EXECUTE FUNCTION public.crm_claim_line_financial_guard();

REVOKE ALL ON FUNCTION public.crm_claim_case_review_guard(),public.crm_claim_event_review_guard(),
  public.crm_claim_line_financial_guard() FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker,crm_trusted_session_issuer,
  crm_payment_receipt_guard,crm_identity_guard,crm_governance_guard,crm_governance_svc;
COMMIT;
