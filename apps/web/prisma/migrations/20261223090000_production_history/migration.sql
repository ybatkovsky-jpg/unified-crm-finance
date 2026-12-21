BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE "ProductionHistory" (
 id BIGSERIAL PRIMARY KEY, "productionId" TEXT, entity TEXT NOT NULL,
 "entityId" TEXT NOT NULL, "actorId" TEXT NOT NULL, action TEXT NOT NULL,
 operation TEXT NOT NULL, "transactionId" BIGINT NOT NULL,
 "changedFields" TEXT[] NOT NULL, "beforeState" JSONB, "afterState" JSONB,
 "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX "ProductionHistory_productionId_id_idx" ON "ProductionHistory" ("productionId",id);
CREATE INDEX "ProductionHistory_entity_entityId_id_idx" ON "ProductionHistory" (entity,"entityId",id);

CREATE FUNCTION crm_c2_history_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' AND pg_trigger_depth()=2 THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'PRODUCTION_HISTORY_APPEND_ONLY' USING ERRCODE='23514';
END; $$;
CREATE TRIGGER c2_history_rows BEFORE INSERT OR UPDATE OR DELETE ON "ProductionHistory"
 FOR EACH ROW EXECUTE FUNCTION crm_c2_history_guard();
CREATE TRIGGER c2_history_truncate BEFORE TRUNCATE ON "ProductionHistory"
 FOR EACH STATEMENT EXECUTE FUNCTION crm_c2_history_guard();

-- Free text, message identifiers, addresses, attributes and file content are excluded.
CREATE FUNCTION crm_c2_state(doc jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT jsonb_object_agg(key,value) FROM jsonb_each(doc)
 WHERE key IN ('id','productionId','projectId','status','type','progress','code','order',
  'partnerId','materialMode','materialsReceivedAt','partnerConfirmedAt','plannedStartDate',
  'plannedEndDate','actualStartDate','actualEndDate','deletedAt','completedAt','assigneeId',
  'startDate','endDate','expectedCompletionDate','direction')
$$;

CREATE FUNCTION crm_c2_capture() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 actor text := NULLIF(current_setting('crm.production_actor',true),'');
 op text := NULLIF(current_setting('crm.production_action',true),'');
 prev jsonb;
 curr jsonb;
 pid text;
 fields text[];
BEGIN
 IF actor IS NULL OR btrim(actor)='' OR op IS NULL THEN
  RAISE EXCEPTION 'PRODUCTION_CONTEXT_REQUIRED' USING ERRCODE='23514';
 END IF;
 IF NOT (CASE TG_TABLE_NAME
   WHEN 'Production' THEN
    (TG_OP='INSERT' AND op='create') OR
    (TG_OP='UPDATE' AND op IN ('update','delete','confirm-date'))
   WHEN 'ProductionStage' THEN
    (TG_OP='INSERT' AND op IN ('create','stage-add')) OR
    (TG_OP='UPDATE' AND op='stage-update') OR (TG_OP='DELETE' AND op='stage-delete')
   WHEN 'ProductionMail' THEN
    (TG_OP='INSERT' AND op IN ('mail-send','mail-receive')) OR
    (TG_OP='UPDATE' AND op IN ('mail-attach','mail-result'))
   ELSE false END) THEN
   RAISE EXCEPTION 'PRODUCTION_WRITE_NOT_ALLOWED' USING ERRCODE='23514';
 END IF;
 IF TG_OP<>'INSERT' THEN prev:=to_jsonb(OLD); END IF;
 IF TG_OP<>'DELETE' THEN curr:=to_jsonb(NEW); END IF;
 IF TG_TABLE_NAME='Production' THEN
  pid:=curr->>'id';
  IF prev IS NOT NULL AND (prev->>'status' NOT IN ('planning','active','paused')
    OR prev->>'deletedAt' IS NOT NULL OR prev->>'projectId' IS DISTINCT FROM curr->>'projectId'
    OR prev->>'id' IS DISTINCT FROM pid) THEN
   RAISE EXCEPTION 'PRODUCTION_IMMUTABLE' USING ERRCODE='23514';
  END IF;
 ELSE
  pid:=coalesce(curr,prev)->>'productionId';
  IF TG_TABLE_NAME='ProductionStage' AND
    (prev->>'status'='completed' OR (TG_OP='UPDATE' AND prev->>'productionId' IS DISTINCT FROM pid)) THEN
   RAISE EXCEPTION 'PRODUCTION_STAGE_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF pid IS NOT NULL AND op<>'mail-result' AND NOT EXISTS (
   SELECT 1 FROM "Production" p JOIN "Project" j ON j.id=p."projectId"
   WHERE p.id=pid AND p."deletedAt" IS NULL AND p.status IN ('planning','active','paused')
   AND j."deletedAt" IS NULL AND j.status<>'completed'
  ) THEN RAISE EXCEPTION 'PRODUCTION_PARENT_CLOSED' USING ERRCODE='23514'; END IF;
 END IF;
 SELECT ARRAY(SELECT k FROM jsonb_object_keys(coalesce(curr,prev)) AS keys(k)
   WHERE k NOT IN ('createdAt','updatedAt') AND (prev->k) IS DISTINCT FROM (curr->k)
   ORDER BY k) INTO fields;
 INSERT INTO "ProductionHistory" ("productionId",entity,"entityId","actorId",action,operation,
   "transactionId","changedFields","beforeState","afterState")
 VALUES (pid,TG_TABLE_NAME,coalesce(curr,prev)->>'id',actor,op,TG_OP,
   txid_current(),fields,crm_c2_state(prev),crm_c2_state(curr));
 RETURN NULL;
END; $$;
CREATE TRIGGER c2_production AFTER INSERT OR UPDATE OR DELETE ON "Production"
 FOR EACH ROW EXECUTE FUNCTION crm_c2_capture();
CREATE TRIGGER c2_stage AFTER INSERT OR UPDATE OR DELETE ON "ProductionStage"
 FOR EACH ROW EXECUTE FUNCTION crm_c2_capture();
CREATE TRIGGER c2_mail AFTER INSERT OR UPDATE OR DELETE ON "ProductionMail"
 FOR EACH ROW EXECUTE FUNCTION crm_c2_capture();
COMMIT;
