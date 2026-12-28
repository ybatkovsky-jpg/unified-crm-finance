-- A released reservation ledger is durable audit history and intentionally keeps
-- the purchaseRequestItemId of its originating line after that line is deleted.
-- This is a historical provenance reference, not a live relational dependency;
-- an FK with SET NULL erased the provenance and an FK with RESTRICT blocked the
-- existing request/item deletion contract. Keep live FKs for warehouse item,
-- project and BOM item; preserve the nullable historical request-line link.
ALTER TABLE "WarehouseReservation"
DROP CONSTRAINT "WarehouseReservation_purchaseRequestItemId_fkey";
