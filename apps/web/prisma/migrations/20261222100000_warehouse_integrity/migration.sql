-- OPS-FIX-02B/D: warehouse integrity. Additive/constraint-only DDL. Requires
-- successful preflight on the target database; no historical row is rewritten.

ALTER TABLE "WarehouseItem"
ADD CONSTRAINT "WarehouseItem_quantity_nonnegative_finite_check"
CHECK ("quantity" >= 0 AND "quantity" <> 'NaN'::double precision AND abs("quantity") < 'Infinity'::double precision);

ALTER TABLE "WarehouseItem"
ADD CONSTRAINT "WarehouseItem_reserved_nonnegative_finite_check"
CHECK ("reservedQty" >= 0 AND "reservedQty" <> 'NaN'::double precision AND abs("reservedQty") < 'Infinity'::double precision);

ALTER TABLE "WarehouseItem"
ADD CONSTRAINT "WarehouseItem_available_nonnegative_finite_check"
CHECK ("availableQty" >= 0 AND "availableQty" <> 'NaN'::double precision AND abs("availableQty") < 'Infinity'::double precision);

ALTER TABLE "WarehouseItem"
ADD CONSTRAINT "WarehouseItem_available_formula_check"
CHECK (abs("availableQty" - ("quantity" - "reservedQty")) < 0.000001);

CREATE UNIQUE INDEX "WarehouseItem_article_normalized_unique"
ON "WarehouseItem"(lower(btrim("article")))
WHERE "article" IS NOT NULL AND btrim("article") <> '';

ALTER TABLE "WarehouseTransaction"
ADD CONSTRAINT "WarehouseTransaction_quantity_positive_finite_check"
CHECK ("quantity" > 0 AND "quantity" <> 'NaN'::double precision AND abs("quantity") < 'Infinity'::double precision);

ALTER TABLE "WarehouseTransaction"
ADD CONSTRAINT "WarehouseTransaction_type_check"
CHECK ("type" IN ('in', 'out', 'reserve', 'release'));

ALTER TABLE "WarehouseTransaction"
ADD CONSTRAINT "WarehouseTransaction_unitcost_nonnegative_finite_check"
CHECK ("unitCost" IS NULL OR ("unitCost" >= 0 AND "unitCost" < 'Infinity'::numeric));

-- Manual reservations have a full ledger record: nullable request linkage,
-- source, responsible actor and reason. Existing request reservations keep
-- source purchase_request and remain linked exactly as before.
ALTER TABLE "WarehouseReservation" ALTER COLUMN "purchaseRequestItemId" DROP NOT NULL;
ALTER TABLE "WarehouseReservation" ALTER COLUMN "projectId" DROP NOT NULL;
ALTER TABLE "WarehouseReservation" ALTER COLUMN "bomItemId" DROP NOT NULL;
ALTER TABLE "WarehouseReservation" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'purchase_request';
ALTER TABLE "WarehouseReservation" ADD COLUMN "createdBy" TEXT;
ALTER TABLE "WarehouseReservation" ADD COLUMN "reason" TEXT;

ALTER TABLE "WarehouseReservation"
ADD CONSTRAINT "WarehouseReservation_manual_origin_check"
CHECK ("source" <> 'manual' OR ("purchaseRequestItemId" IS NULL AND "createdBy" IS NOT NULL AND btrim(coalesce("reason", '')) <> ''));

ALTER TABLE "WarehouseReservation"
ADD CONSTRAINT "WarehouseReservation_warehouseItemId_fkey" FOREIGN KEY ("warehouseItemId") REFERENCES "WarehouseItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WarehouseReservation"
ADD CONSTRAINT "WarehouseReservation_purchaseRequestItemId_fkey" FOREIGN KEY ("purchaseRequestItemId") REFERENCES "PurchaseRequestItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WarehouseReservation"
ADD CONSTRAINT "WarehouseReservation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WarehouseReservation"
ADD CONSTRAINT "WarehouseReservation_bomItemId_fkey" FOREIGN KEY ("bomItemId") REFERENCES "BOMItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "WarehouseOperationIdempotency" (
  "id" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "operation" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "warehouseItemId" TEXT NOT NULL,
  "transactionId" TEXT,
  "resultSnapshot" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WarehouseOperationIdempotency_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WarehouseOperationIdempotency_transactionId_key" ON "WarehouseOperationIdempotency"("transactionId");
CREATE UNIQUE INDEX "WarehouseOperationIdempotency_actorId_operation_idempotencyKey_key" ON "WarehouseOperationIdempotency"("actorId", "operation", "idempotencyKey");
CREATE INDEX "WarehouseOperationIdempotency_warehouseItemId_idx" ON "WarehouseOperationIdempotency"("warehouseItemId");
