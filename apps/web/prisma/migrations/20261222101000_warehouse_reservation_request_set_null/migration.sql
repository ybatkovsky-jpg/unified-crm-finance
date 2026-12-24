-- Exhausted/paid reservation ledger rows are history and must survive deletion
-- of the purchase-request line after the request lifecycle released them.
-- ON DELETE SET NULL keeps the row (quantity, remaining, source, createdBy)
-- while removing only the optional purchase-request linkage.
ALTER TABLE "WarehouseReservation"
DROP CONSTRAINT "WarehouseReservation_purchaseRequestItemId_fkey";
ALTER TABLE "WarehouseReservation"
ADD CONSTRAINT "WarehouseReservation_purchaseRequestItemId_fkey" FOREIGN KEY ("purchaseRequestItemId") REFERENCES "PurchaseRequestItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;
