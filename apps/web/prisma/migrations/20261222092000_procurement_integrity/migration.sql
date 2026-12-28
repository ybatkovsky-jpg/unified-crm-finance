-- OPS-FIX-01B: durable server-side idempotency for purchase-request creation.
-- Additive only; no existing request is deleted or rewritten.
CREATE TABLE "PurchaseRequestIdempotency" (
    "id" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "requestId" TEXT,
    "resultSnapshot" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PurchaseRequestIdempotency_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PurchaseRequestIdempotency_actorId_operation_idempotencyKey_key"
ON "PurchaseRequestIdempotency"("actorId", "operation", "idempotencyKey");

CREATE INDEX "PurchaseRequestIdempotency_requestId_idx"
ON "PurchaseRequestIdempotency"("requestId");

CREATE INDEX "PurchaseRequestIdempotency_projectId_idx"
ON "PurchaseRequestIdempotency"("projectId");

-- One BOM line may appear at most once inside a single request. The same BOM line
-- is intentionally allowed in multiple requests (partial purchases / suppliers).
ALTER TABLE "PurchaseRequestItem"
ADD CONSTRAINT "PurchaseRequestItem_requestId_bomItemId_key" UNIQUE ("requestId", "bomItemId");

-- Defensive numeric constraints; preflight on the target DB must pass before deploy.
ALTER TABLE "PurchaseRequestItem"
ADD CONSTRAINT "PurchaseRequestItem_quantity_positive_finite_check"
CHECK ("quantity" > 0 AND "quantity" <> 'NaN'::double precision AND abs("quantity") < 'Infinity'::double precision);

ALTER TABLE "PurchaseRequestItem"
ADD CONSTRAINT "PurchaseRequestItem_price_nonnegative_check"
CHECK ("price" >= 0);
