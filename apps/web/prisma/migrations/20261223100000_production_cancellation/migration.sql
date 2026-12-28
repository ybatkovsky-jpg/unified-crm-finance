BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM "Production" WHERE status='cancelled') THEN
 RAISE EXCEPTION 'Historical cancellation requires reconciliation' USING ERRCODE='23514';
 END IF;
END $$;
CREATE TABLE "ProductionCancellation" (
 "productionId" TEXT PRIMARY KEY REFERENCES "Production"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "actorId" TEXT NOT NULL CHECK (btrim("actorId")<>''),
 reason TEXT NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 1000 AND reason=btrim(reason)),
 "previousStatus" TEXT NOT NULL CHECK ("previousStatus" IN ('planning','active','paused')),
 "idempotencyKey" TEXT NOT NULL CHECK ("idempotencyKey" ~ '^[A-Za-z0-9_-]{16,128}$'),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "ProductionCancellation_actorId_idempotencyKey_key" ON "ProductionCancellation"("actorId","idempotencyKey");
CREATE INDEX "ProductionCancellation_createdAt_idx" ON "ProductionCancellation"("createdAt");
CREATE FUNCTION crm_c3_metadata_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p "Production"%ROWTYPE;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'CANCELLATION_IMMUTABLE' USING ERRCODE='23514'; END IF;
 SELECT * INTO p FROM "Production" WHERE id=NEW."productionId" FOR UPDATE;
 IF NOT FOUND OR p."deletedAt" IS NOT NULL OR p.status NOT IN ('planning','active','paused')
 OR p.status IS DISTINCT FROM NEW."previousStatus"
 OR current_setting('crm.production_action',true) IS DISTINCT FROM 'cancel'
 OR current_setting('crm.production_actor',true) IS DISTINCT FROM NEW."actorId" THEN
 RAISE EXCEPTION 'CANCELLATION_METADATA_INVALID' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER c3_metadata_guard BEFORE INSERT OR UPDATE OR DELETE ON "ProductionCancellation" FOR EACH ROW EXECUTE FUNCTION crm_c3_metadata_guard();
CREATE TRIGGER c3_metadata_truncate BEFORE TRUNCATE ON "ProductionCancellation" FOR EACH STATEMENT EXECUTE FUNCTION crm_c3_metadata_guard();
CREATE FUNCTION crm_c3_production_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.status='cancelled' THEN RAISE EXCEPTION 'CANCELLED_INSERT' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF OLD.status='cancelled' THEN RAISE EXCEPTION 'CANCELLED_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 IF NEW.status='cancelled' THEN
  IF OLD.status NOT IN ('planning','active','paused') OR OLD."deletedAt" IS NOT NULL
  OR (to_jsonb(NEW)-ARRAY['status','updatedAt']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','updatedAt'])
  OR NOT EXISTS (SELECT 1 FROM "ProductionCancellation" c WHERE c."productionId"=OLD.id
   AND c."previousStatus"=OLD.status AND c."actorId"=current_setting('crm.production_actor',true)) THEN
   RAISE EXCEPTION 'CANCELLATION_TRANSITION_INVALID' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER c3_production_guard BEFORE INSERT OR UPDATE OR DELETE ON "Production" FOR EACH ROW EXECUTE FUNCTION crm_c3_production_guard();
CREATE FUNCTION crm_c3_metadata_commit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM "Production" WHERE id=NEW."productionId" AND status='cancelled' AND "deletedAt" IS NULL) THEN
 RAISE EXCEPTION 'CANCELLATION_STATE_REQUIRED' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER c3_metadata_commit AFTER INSERT ON "ProductionCancellation" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION crm_c3_metadata_commit();
COMMIT;
