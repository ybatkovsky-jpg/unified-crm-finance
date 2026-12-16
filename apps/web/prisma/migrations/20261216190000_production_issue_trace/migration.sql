-- Existing movements remain unchanged; new production issues carry a durable link.
ALTER TABLE "WarehouseTransaction" ADD COLUMN "productionId" TEXT;
CREATE INDEX "WarehouseTransaction_productionId_idx" ON "WarehouseTransaction"("productionId");
ALTER TABLE "WarehouseTransaction" ADD CONSTRAINT "WarehouseTransaction_productionId_fkey" FOREIGN KEY ("productionId") REFERENCES "Production"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WarehouseTransaction" ADD CONSTRAINT "warehouse_production_issue_shape" CHECK ("productionId" IS NULL OR (type='out' AND "bomItemId" IS NOT NULL AND "projectId" IS NOT NULL));
