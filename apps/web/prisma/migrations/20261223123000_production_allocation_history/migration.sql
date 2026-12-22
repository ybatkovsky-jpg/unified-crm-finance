BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE "ProductionMaterialAllocationHistory" (
 "id" BIGSERIAL PRIMARY KEY,
 "productionId" TEXT NOT NULL,
 "bomItemId" TEXT NOT NULL,
 "beforeQuantityMicros" BIGINT,
 "afterQuantityMicros" BIGINT NOT NULL,
 "actorId" TEXT NOT NULL CHECK (btrim("actorId") <> ''),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "operation" TEXT NOT NULL,
 CONSTRAINT allocation_history_shape CHECK (
 "afterQuantityMicros" BETWEEN 1 AND 9007199254740991 AND
 (("operation"='CREATE' AND "beforeQuantityMicros" IS NULL) OR
 ("operation"='UPDATE' AND "beforeQuantityMicros" IS NOT NULL AND
 "beforeQuantityMicros" BETWEEN 1 AND 9007199254740991 AND
 "beforeQuantityMicros"<>"afterQuantityMicros"))),
 FOREIGN KEY ("productionId","bomItemId") REFERENCES "ProductionMaterialAllocation"("productionId","bomItemId") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "ProductionMaterialAllocationHistory_productionId_bomItemId_id_idx"
 ON "ProductionMaterialAllocationHistory"("productionId","bomItemId","id");
CREATE FUNCTION crm_d_allocation_history_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' AND pg_trigger_depth()=2 THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'ALLOCATION_HISTORY_IMMUTABLE' USING ERRCODE='23514';
END; $$;
CREATE TRIGGER crm_d_allocation_history_guard BEFORE INSERT OR UPDATE OR DELETE
 ON "ProductionMaterialAllocationHistory" FOR EACH ROW EXECUTE FUNCTION crm_d_allocation_history_guard();
CREATE TRIGGER crm_d_allocation_history_no_truncate BEFORE TRUNCATE
 ON "ProductionMaterialAllocationHistory" FOR EACH STATEMENT EXECUTE FUNCTION crm_d_allocation_history_guard();
CREATE FUNCTION crm_d_allocation_history_append() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
 INSERT INTO "ProductionMaterialAllocationHistory" ("productionId","bomItemId","afterQuantityMicros","actorId","operation")
 VALUES (NEW."productionId",NEW."bomItemId",NEW."quantityMicros",NEW."createdBy",'CREATE');
 ELSIF NEW."quantityMicros" IS DISTINCT FROM OLD."quantityMicros" THEN
 INSERT INTO "ProductionMaterialAllocationHistory" ("productionId","bomItemId","beforeQuantityMicros","afterQuantityMicros","actorId","operation")
 VALUES (NEW."productionId",NEW."bomItemId",OLD."quantityMicros",NEW."quantityMicros",NEW."updatedBy",'UPDATE');
 END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER crm_d_allocation_history_append AFTER INSERT OR UPDATE
 ON "ProductionMaterialAllocation" FOR EACH ROW EXECUTE FUNCTION crm_d_allocation_history_append();
COMMIT;
