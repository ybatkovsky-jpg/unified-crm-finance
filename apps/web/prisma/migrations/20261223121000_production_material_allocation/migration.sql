BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE "ProductionMaterialAllocation" (
 "productionId" TEXT NOT NULL REFERENCES "Production"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "bomItemId" TEXT NOT NULL REFERENCES "BOMItem"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 "quantityMicros" BIGINT NOT NULL CHECK ("quantityMicros" BETWEEN 1 AND 9007199254740991),
 "createdBy" TEXT NOT NULL CHECK (btrim("createdBy")<>''),
 "updatedBy" TEXT NOT NULL CHECK (btrim("updatedBy")<>''),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL,
 PRIMARY KEY ("productionId","bomItemId")
);
CREATE INDEX "ProductionMaterialAllocation_bomItemId_idx" ON "ProductionMaterialAllocation" ("bomItemId");
CREATE FUNCTION crm_d_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p "Production"%ROWTYPE; capacity numeric; allocated numeric;
BEGIN
 IF TG_OP='UPDATE' AND (NEW."productionId",NEW."bomItemId",NEW."createdBy",NEW."createdAt")
 IS DISTINCT FROM (OLD."productionId",OLD."bomItemId",OLD."createdBy",OLD."createdAt") THEN
  RAISE EXCEPTION 'ALLOCATION_IDENTITY_IMMUTABLE' USING ERRCODE='23514';
 END IF;
 IF TG_OP='DELETE' THEN
  RAISE EXCEPTION 'ALLOCATION_DELETE_REQUIRES_POLICY' USING ERRCODE='23514';
 END IF;
 SELECT * INTO p FROM "Production" WHERE id=NEW."productionId" FOR UPDATE;
 IF NOT FOUND OR p.status<>'planning' OR p."deletedAt" IS NOT NULL OR p."materialMode" IS DISTINCT FROM 'our_materials' THEN
  RAISE EXCEPTION 'ALLOCATION_PRODUCTION_INVALID' USING ERRCODE='23514';
 END IF;
 SELECT round(i.quantity::numeric*1000000) INTO capacity FROM "BOMItem" i JOIN "BOM" b ON b.id=i."bomId"
 WHERE i.id=NEW."bomItemId" AND b."projectId"=p."projectId" FOR UPDATE OF i;
 IF NOT FOUND OR capacity IS NULL OR capacity::text IN ('NaN','Infinity','-Infinity') THEN
  RAISE EXCEPTION 'ALLOCATION_BOM_INVALID' USING ERRCODE='23514';
 END IF;
 SELECT coalesce(sum("quantityMicros"),0) INTO allocated FROM "ProductionMaterialAllocation"
 WHERE "bomItemId"=NEW."bomItemId" AND "productionId"<>NEW."productionId";
 IF allocated+NEW."quantityMicros">capacity THEN
  RAISE EXCEPTION 'ALLOCATION_EXCEEDS_BOM' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER d_allocation_guard BEFORE INSERT OR UPDATE OR DELETE ON "ProductionMaterialAllocation"
 FOR EACH ROW EXECUTE FUNCTION crm_d_allocation_guard();
CREATE FUNCTION crm_d_bom_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allocated numeric;
BEGIN
 SELECT coalesce(sum("quantityMicros"),0) INTO allocated FROM "ProductionMaterialAllocation" WHERE "bomItemId"=OLD.id;
 IF allocated>0 AND (NEW."bomId" IS DISTINCT FROM OLD."bomId" OR NEW.quantity::text IN ('NaN','Infinity','-Infinity') OR round(NEW.quantity::numeric*1000000)<allocated) THEN
  RAISE EXCEPTION 'BOM_BELOW_ALLOCATED_DEMAND' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER d_bom_allocation_guard BEFORE UPDATE ON "BOMItem" FOR EACH ROW EXECUTE FUNCTION crm_d_bom_allocation_guard();
COMMIT;
