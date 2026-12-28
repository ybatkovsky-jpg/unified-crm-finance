-- Preserve historical operational approval while enforcing the new line rules on new approval transitions.
-- Migration 135's financial-line trigger continues to block new financial approvals.
BEGIN;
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
    OR TG_OP='UPDATE' AND OLD."operationStatus" IS DISTINCT FROM NEW."operationStatus" AND NEW."operationStatus"='APPROVED' AND EXISTS(SELECT 1 FROM public."ClaimLine" l WHERE l."claimId"=NEW.id AND (
      CASE WHEN l."lineKind"::text IN ('REVENUE_CORRECTION','COST_CORRECTION','CLIENT_COMPENSATION','SUPPLIER_RECOVERY','STOCK_RETURN')
        THEN l.status NOT IN ('DRAFT','CANCELLED')
        ELSE l.status NOT IN ('APPROVED','CANCELLED') END))
    OR NEW."operationStatus" IN ('REJECTED','CANCELLED') AND (NEW."settlementStatus"<>'NOT_REQUIRED'
      OR EXISTS(SELECT 1 FROM public."ClaimLine" WHERE "claimId"=NEW.id AND status<>'CANCELLED'))
    THEN RAISE EXCEPTION 'CLAIM_LINE_STATUS_MISMATCH' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;


COMMIT;
