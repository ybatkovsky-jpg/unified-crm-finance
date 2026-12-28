BEGIN;
SET LOCAL lock_timeout = '5s';
-- Terminal allocations remain immutable. Only actual issues retain capacity.
CREATE VIEW crm_d_allocation_capacity AS
 SELECT a."productionId",a."bomItemId",a."quantityMicros",
 CASE WHEN p.status IN ('completed','cancelled') OR p."deletedAt" IS NOT NULL
 THEN coalesce((SELECT sum(round(t.quantity::numeric*1000000))
 FROM "WarehouseTransaction" t WHERE t."productionId"=a."productionId"
 AND t."bomItemId"=a."bomItemId" AND t.type='out'),0)
 ELSE a."quantityMicros"::numeric END AS "occupiedMicros"
 FROM "ProductionMaterialAllocation" a JOIN "Production" p ON p.id=a."productionId";
CREATE OR REPLACE FUNCTION crm_d_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p "Production"%ROWTYPE; capacity numeric; allocated numeric;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'ALLOCATION_DELETE_REQUIRES_POLICY' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' AND (NEW."productionId",NEW."bomItemId",NEW."createdBy",NEW."createdAt")
 IS DISTINCT FROM (OLD."productionId",OLD."bomItemId",OLD."createdBy",OLD."createdAt") THEN
 RAISE EXCEPTION 'ALLOCATION_IDENTITY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 SELECT * INTO p FROM "Production" WHERE id=NEW."productionId" FOR UPDATE;
 IF NOT FOUND OR p.status<>'planning' OR p."deletedAt" IS NOT NULL OR p."materialMode" IS DISTINCT FROM 'our_materials' THEN
 RAISE EXCEPTION 'ALLOCATION_PRODUCTION_INVALID' USING ERRCODE='23514'; END IF;
 SELECT round(i.quantity::numeric*1000000) INTO capacity FROM "BOMItem" i JOIN "BOM" b ON b.id=i."bomId"
 WHERE i.id=NEW."bomItemId" AND b."projectId"=p."projectId" FOR UPDATE OF i;
 IF NOT FOUND OR capacity IS NULL OR capacity::text IN ('NaN','Infinity','-Infinity') THEN
 RAISE EXCEPTION 'ALLOCATION_BOM_INVALID' USING ERRCODE='23514'; END IF;
 SELECT coalesce(sum("occupiedMicros"),0) INTO allocated FROM crm_d_allocation_capacity
 WHERE "bomItemId"=NEW."bomItemId" AND "productionId"<>NEW."productionId";
 IF allocated+NEW."quantityMicros">capacity THEN
 RAISE EXCEPTION 'ALLOCATION_EXCEEDS_BOM' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END; $$;
CREATE OR REPLACE FUNCTION crm_d_bom_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allocated numeric;
BEGIN
 SELECT coalesce(sum("occupiedMicros"),0) INTO allocated FROM crm_d_allocation_capacity WHERE "bomItemId"=OLD.id;
 IF EXISTS (SELECT 1 FROM "ProductionMaterialAllocation" WHERE "bomItemId"=OLD.id)
 AND (NEW."bomId" IS DISTINCT FROM OLD."bomId" OR NEW.quantity::text IN ('NaN','Infinity','-Infinity') OR round(NEW.quantity::numeric*1000000)<allocated) THEN
 RAISE EXCEPTION 'BOM_BELOW_ALLOCATED_DEMAND' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END; $$;
COMMIT;
