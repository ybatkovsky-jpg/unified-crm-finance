-- FIN-D.2A operational integrity. Existing migration 133 remains immutable.
BEGIN;
ALTER TABLE public."ClaimCase" ADD COLUMN "contactId" text;
ALTER TABLE public."ClaimCase" ADD COLUMN "mutationTxid" bigint;
UPDATE public."ClaimCase" c SET "contactId"=p."contactId" FROM public."Project" p WHERE p.id=c."projectId";
ALTER TABLE public."ClaimCase" ADD CONSTRAINT "ClaimCase_contactId_fkey" FOREIGN KEY("contactId") REFERENCES public."Contact"(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."ClaimCase" ADD CONSTRAINT "ClaimCase_approvedBy_fkey" FOREIGN KEY("approvedBy") REFERENCES public."User"(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."ClaimCase" ADD CONSTRAINT "ClaimCase_closedBy_fkey" FOREIGN KEY("closedBy") REFERENCES public."User"(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."ClaimEvent" ADD COLUMN "claimVersion" integer CHECK("claimVersion" IS NULL OR "claimVersion">0);
CREATE UNIQUE INDEX "ClaimEvent_claimId_claimVersion_key" ON public."ClaimEvent"("claimId","claimVersion");

CREATE FUNCTION public.crm_claim_case_guard() RETURNS trigger LANGUAGE plpgsql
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
    OR (OLD."operationStatus"='DRAFT' AND NEW."operationStatus"='DRAFT' AND NEW."settlementStatus" IN ('PENDING','NOT_REQUIRED')))
    THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_NOT_AVAILABLE' USING ERRCODE='23514'; END IF;
  NEW."mutationTxid":=txid_current();
  RETURN NEW;
END $$;
CREATE TRIGGER claim_case_guard BEFORE INSERT OR UPDATE ON public."ClaimCase" FOR EACH ROW EXECUTE FUNCTION public.crm_claim_case_guard();

CREATE FUNCTION public.crm_claim_line_guard() RETURNS trigger LANGUAGE plpgsql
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
        OR OLD.status IN ('DRAFT','APPROVED') AND NEW.status='CANCELLED' AND claim_status IN ('REJECTED','CANCELLED')))
      OR claim_status IN ('CLOSED','REJECTED','CANCELLED') AND NEW.status=OLD.status
      THEN RAISE EXCEPTION 'CLAIM_LINE_IMMUTABLE' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER claim_line_guard BEFORE INSERT OR UPDATE ON public."ClaimLine" FOR EACH ROW EXECUTE FUNCTION public.crm_claim_line_guard();

CREATE FUNCTION public.crm_claim_event_version_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE claim_version integer; claim_status public."ClaimOperationStatus"; mutation_txid bigint;
BEGIN
  SELECT version,"operationStatus","mutationTxid" INTO claim_version,claim_status,mutation_txid FROM public."ClaimCase" WHERE id=NEW."claimId";
  IF NOT FOUND OR NEW."claimVersion" IS DISTINCT FROM claim_version OR NEW."toStatus" IS DISTINCT FROM claim_status
    OR mutation_txid IS DISTINCT FROM txid_current()
    OR (NEW."eventType" IN ('REJECTED','CANCELLED') AND coalesce(btrim(NEW.reason),'')='')
    THEN RAISE EXCEPTION 'CLAIM_EVENT_VERSION_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER claim_event_version_guard BEFORE INSERT ON public."ClaimEvent" FOR EACH ROW EXECUTE FUNCTION public.crm_claim_event_version_guard();

CREATE FUNCTION public.crm_claim_commit_guard() RETURNS trigger LANGUAGE plpgsql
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
    OR NEW."operationStatus"='APPROVED' AND EXISTS(SELECT 1 FROM public."ClaimLine" WHERE "claimId"=NEW.id AND status NOT IN ('APPROVED','CANCELLED'))
    OR NEW."operationStatus" IN ('REJECTED','CANCELLED') AND (NEW."settlementStatus"<>'NOT_REQUIRED'
      OR EXISTS(SELECT 1 FROM public."ClaimLine" WHERE "claimId"=NEW.id AND status<>'CANCELLED'))
    THEN RAISE EXCEPTION 'CLAIM_LINE_STATUS_MISMATCH' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER claim_commit_guard AFTER INSERT OR UPDATE ON public."ClaimCase"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.crm_claim_commit_guard();
REVOKE ALL ON FUNCTION public.crm_claim_case_guard(),public.crm_claim_line_guard(),public.crm_claim_event_version_guard(),
  public.crm_claim_commit_guard() FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker,crm_trusted_session_issuer,
  crm_payment_receipt_guard,crm_identity_guard,crm_governance_guard,crm_governance_svc;
COMMIT;
