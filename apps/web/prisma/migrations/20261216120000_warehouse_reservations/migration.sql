CREATE TABLE "WarehouseReservation" (
"id" TEXT PRIMARY KEY, "purchaseRequestItemId" TEXT NOT NULL UNIQUE,
"warehouseItemId" TEXT NOT NULL, "projectId" TEXT NOT NULL, "bomItemId" TEXT NOT NULL,
"quantity" DOUBLE PRECISION NOT NULL CHECK ("quantity">0 AND "quantity"<'Infinity'::float8),
"remaining" DOUBLE PRECISION NOT NULL CHECK ("remaining">=0 AND "remaining"<="quantity"),
"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "WarehouseReservation_warehouseItemId_bomItemId_idx" ON "WarehouseReservation"("warehouseItemId","bomItemId");
ALTER TABLE "WarehouseTransaction" ADD COLUMN "reservationId" TEXT;
