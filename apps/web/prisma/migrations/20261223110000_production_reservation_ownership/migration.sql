BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "WarehouseReservation" ADD COLUMN "productionId" TEXT;
ALTER TABLE "WarehouseReservation" ADD CONSTRAINT "WarehouseReservation_productionId_fkey"
 FOREIGN KEY ("productionId") REFERENCES "Production"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "WarehouseReservation_productionId_warehouseItemId_idx" ON "WarehouseReservation"("productionId","warehouseItemId");
ALTER TABLE "WarehouseReservation" ADD CONSTRAINT "WarehouseReservation_production_origin_check" CHECK (
 ("source" <> 'production' AND "productionId" IS NULL)
 OR ("source" = 'production' AND "productionId" IS NOT NULL AND "projectId" IS NOT NULL
 AND "bomItemId" IS NOT NULL AND "purchaseRequestItemId" IS NULL
 AND btrim(coalesce("createdBy",'')) <> '' AND btrim(coalesce("reason",'')) <> ''
 AND "quantity" > 0 AND "quantity" < 'Infinity'::float8 AND "remaining" >= 0 AND "remaining" <= "quantity")
);
CREATE FUNCTION crm_c4_reservation_origin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'UPDATE' THEN
  IF OLD."productionId" IS DISTINCT FROM NEW."productionId" OR
     (OLD.source IS DISTINCT FROM NEW.source AND (OLD.source='production' OR NEW.source='production')) OR
     (OLD.source='production' AND (to_jsonb(OLD)-'remaining') IS DISTINCT FROM (to_jsonb(NEW)-'remaining')) THEN
   RAISE EXCEPTION 'Production reservation origin is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
 END IF;
 IF NEW.source='production' THEN
  IF NOT EXISTS (SELECT 1 FROM "Production" p JOIN "BOM" b ON b."projectId"=p."projectId"
    JOIN "BOMItem" i ON i."bomId"=b.id WHERE p.id=NEW."productionId" AND p."projectId"=NEW."projectId"
    AND i.id=NEW."bomItemId" AND p."deletedAt" IS NULL AND p.status IN ('planning','active','paused')
    AND p."materialMode"='our_materials') THEN
   RAISE EXCEPTION 'Invalid production reservation owner' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER crm_c4_reservation_origin BEFORE INSERT OR UPDATE ON "WarehouseReservation"
 FOR EACH ROW EXECUTE FUNCTION crm_c4_reservation_origin_guard();
COMMIT;
