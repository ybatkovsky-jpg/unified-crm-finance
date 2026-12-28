BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "Production" ADD COLUMN "partnerMaterialsConfirmedAt" TIMESTAMP(3);
CREATE OR REPLACE FUNCTION crm_c2_state(doc jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT jsonb_object_agg(key,value) FROM jsonb_each(doc)
 WHERE key IN ('id','productionId','projectId','status','type','progress','code','order',
  'partnerId','materialMode','materialsReceivedAt','partnerConfirmedAt','partnerMaterialsConfirmedAt','plannedStartDate',
  'plannedEndDate','actualStartDate','actualEndDate','deletedAt','completedAt','assigneeId',
  'startDate','endDate','expectedCompletionDate','direction')
$$;
CREATE FUNCTION crm_d_partner_material_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW."partnerMaterialsConfirmedAt" IS NOT NULL THEN
   RAISE EXCEPTION 'PARTNER_MATERIAL_CONFIRMATION_REQUIRES_UPDATE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
 END IF;
 IF OLD."partnerMaterialsConfirmedAt" IS DISTINCT FROM NEW."partnerMaterialsConfirmedAt" THEN
  IF OLD."partnerMaterialsConfirmedAt" IS NOT NULL OR NEW."partnerMaterialsConfirmedAt" IS NULL
   OR OLD."materialMode" IS DISTINCT FROM 'partner_materials'
   OR NEW."materialMode" IS DISTINCT FROM 'partner_materials'
   OR OLD."partnerId" IS NULL OR NEW."partnerId" IS DISTINCT FROM OLD."partnerId"
   OR OLD.status NOT IN ('planning','active','paused') OR OLD."deletedAt" IS NOT NULL
   OR current_setting('crm.production_action',true) IS DISTINCT FROM 'update'
   OR NULLIF(btrim(current_setting('crm.production_actor',true)),'') IS NULL
   OR NOT EXISTS (SELECT 1 FROM "Project" j WHERE j.id=OLD."projectId" AND j."deletedAt" IS NULL AND j.status<>'completed')
  THEN RAISE EXCEPTION 'PARTNER_MATERIAL_CONFIRMATION_INVALID' USING ERRCODE='23514'; END IF;
 END IF;
 IF OLD."partnerMaterialsConfirmedAt" IS NOT NULL AND
  (NEW."partnerId" IS DISTINCT FROM OLD."partnerId" OR NEW."materialMode" IS DISTINCT FROM OLD."materialMode")
 THEN RAISE EXCEPTION 'PARTNER_MATERIAL_CONFIRMATION_IMMUTABLE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER d_partner_material_guard BEFORE INSERT OR UPDATE ON "Production"
 FOR EACH ROW EXECUTE FUNCTION crm_d_partner_material_guard();
COMMIT;
