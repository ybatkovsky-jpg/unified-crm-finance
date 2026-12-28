-- Optional explicit attribution for automatically posted delivery/installation costs.
-- Null keeps existing behavior: auto-post only when project has exactly one allocation.
ALTER TABLE "Delivery" ADD COLUMN "costAllocationId" TEXT;
ALTER TABLE "Installation" ADD COLUMN "costAllocationId" TEXT;

CREATE INDEX "Delivery_costAllocationId_idx" ON "Delivery"("costAllocationId");
CREATE INDEX "Installation_costAllocationId_idx" ON "Installation"("costAllocationId");

ALTER TABLE "Delivery"
  ADD CONSTRAINT "Delivery_costAllocationId_fkey"
  FOREIGN KEY ("costAllocationId") REFERENCES "AcceptanceAllocation"("id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "Installation"
  ADD CONSTRAINT "Installation_costAllocationId_fkey"
  FOREIGN KEY ("costAllocationId") REFERENCES "AcceptanceAllocation"("id")
  ON DELETE RESTRICT ON UPDATE RESTRICT;
