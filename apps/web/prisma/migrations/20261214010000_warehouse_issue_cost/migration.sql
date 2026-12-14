ALTER TABLE "WarehouseTransaction"
  ADD COLUMN "projectId" TEXT,
  ADD COLUMN "unitCost" DECIMAL(15, 2);

UPDATE "WarehouseTransaction" AS movement
SET "projectId" = bom."projectId",
    "unitCost" = CASE WHEN item.price > 0 THEN item.price END
FROM "BOMItem" AS item
JOIN "BOM" AS bom ON bom.id = item."bomId"
WHERE movement.type = 'out' AND movement."bomItemId" = item.id;

CREATE INDEX "WarehouseTransaction_projectId_idx" ON "WarehouseTransaction"("projectId");
ALTER TABLE "WarehouseTransaction" ADD CONSTRAINT "WarehouseTransaction_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
