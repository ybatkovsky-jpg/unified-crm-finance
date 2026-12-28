-- Transactional outbox for guaranteed follow-up of post-commit finance reconciliation.
CREATE TABLE "FinanceOutbox" (
  "id" TEXT NOT NULL,
  "topic" TEXT NOT NULL,
  "dedupeKey" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT,
  "availableAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "processedAt" TIMESTAMPTZ(6),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "FinanceOutbox_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "FinanceOutbox_status_valid" CHECK ("status" IN ('PENDING','PROCESSED')),
  CONSTRAINT "FinanceOutbox_attempts_nonnegative" CHECK ("attempts" >= 0),
  CONSTRAINT "FinanceOutbox_topic_nonempty" CHECK (btrim("topic") <> '')
);
CREATE UNIQUE INDEX "FinanceOutbox_dedupeKey_key" ON "FinanceOutbox"("dedupeKey");
CREATE INDEX "FinanceOutbox_topic_status_availableAt_idx" ON "FinanceOutbox"("topic", "status", "availableAt");
