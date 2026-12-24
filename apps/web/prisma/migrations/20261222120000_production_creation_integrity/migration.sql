-- OPS-FIX-03B: additive durable idempotency and transactional outbox for production creation.
CREATE TABLE "ProductionOperationIdempotency" (
  "id" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "operation" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "productionId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductionOperationIdempotency_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProductionOperationIdempotency_productionId_key" ON "ProductionOperationIdempotency"("productionId");
CREATE UNIQUE INDEX "ProductionOperationIdempotency_actorId_operation_idempotencyKey_key" ON "ProductionOperationIdempotency"("actorId", "operation", "idempotencyKey");
CREATE INDEX "ProductionOperationIdempotency_productionId_idx" ON "ProductionOperationIdempotency"("productionId");

CREATE TABLE "ProductionWorkflowOutbox" (
  "id" TEXT NOT NULL,
  "eventKey" TEXT NOT NULL,
  "operation" TEXT NOT NULL,
  "productionId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT,
  "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "processedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductionWorkflowOutbox_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProductionWorkflowOutbox_eventKey_key" ON "ProductionWorkflowOutbox"("eventKey");
CREATE INDEX "ProductionWorkflowOutbox_status_availableAt_idx" ON "ProductionWorkflowOutbox"("status", "availableAt");
CREATE INDEX "ProductionWorkflowOutbox_productionId_idx" ON "ProductionWorkflowOutbox"("productionId");
