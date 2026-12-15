-- Nullable trace key: historical movements remain unchanged.
ALTER TABLE "WarehouseTransaction" ADD COLUMN "purchaseRequestItemId" TEXT;
CREATE UNIQUE INDEX "WarehouseTransaction_purchaseRequestItemId_key" ON "WarehouseTransaction"("purchaseRequestItemId");
