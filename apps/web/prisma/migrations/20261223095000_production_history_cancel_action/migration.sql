BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE OR REPLACE FUNCTION crm_c2_capture() RETURNS trigger LANGUAGE plpgsql AS $$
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
    (TG_OP='UPDATE' AND op IN ('update','delete','confirm-date','cancel'))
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
  IF op='cancel' AND (prev->>'status' NOT IN ('planning','active','paused') OR curr->>'status' IS DISTINCT FROM 'cancelled'
    OR (prev - ARRAY['status','updatedAt']) IS DISTINCT FROM (curr - ARRAY['status','updatedAt'])) THEN
   RAISE EXCEPTION 'PRODUCTION_CANCEL_TRANSITION_INVALID' USING ERRCODE='23514';
  END IF;
  IF curr->>'status'='cancelled' AND op<>'cancel' THEN
   RAISE EXCEPTION 'PRODUCTION_CANCEL_CONTEXT_REQUIRED' USING ERRCODE='23514';
  END IF;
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
COMMIT;
