ALTER TABLE "WarehouseTransaction" ADD COLUMN "deliveryId" TEXT, ADD COLUMN "deliveryInvoiceItemId" TEXT;
CREATE UNIQUE INDEX "WarehouseTransaction_deliveryId_deliveryInvoiceItemId_key" ON "WarehouseTransaction"("deliveryId","deliveryInvoiceItemId");
