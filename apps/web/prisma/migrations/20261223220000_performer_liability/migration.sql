-- Performer liability accrual and settlement ledger for earned work (designer bonus first).
CREATE TABLE "PerformerLiability" (
  "id" TEXT NOT NULL,
  "costEventId" TEXT NOT NULL,
  "performerId" TEXT,
  "amountKopecks" BIGINT NOT NULL,
  "outstandingKopecks" BIGINT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "PerformerLiability_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PerformerLiability_amount_positive" CHECK ("amountKopecks" > 0),
  CONSTRAINT "PerformerLiability_outstanding_nonnegative" CHECK ("outstandingKopecks" >= 0 AND "outstandingKopecks" <= "amountKopecks"),
  CONSTRAINT "PerformerLiability_status_valid" CHECK ("status" IN ('OPEN','PARTIAL','SETTLED'))
);

CREATE UNIQUE INDEX "PerformerLiability_costEventId_key" ON "PerformerLiability"("costEventId");
CREATE INDEX "PerformerLiability_performerId_status_idx" ON "PerformerLiability"("performerId", "status");
CREATE INDEX "PerformerLiability_status_idx" ON "PerformerLiability"("status");
ALTER TABLE "PerformerLiability" ADD CONSTRAINT "PerformerLiability_costEventId_fkey"
  FOREIGN KEY ("costEventId") REFERENCES "CostEvent"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "PerformerLiabilityLedger" (
  "id" TEXT NOT NULL,
  "liabilityId" TEXT NOT NULL,
  "costEventId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "amountKopecks" BIGINT NOT NULL,
  "payoutEventId" TEXT,
  "businessDate" DATE NOT NULL,
  "periodKey" CHAR(7) NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PerformerLiabilityLedger_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PerformerLiabilityLedger_kind_valid" CHECK ("kind" IN ('ACCRUE','SETTLE','ADJUST','REVERSE')),
  CONSTRAINT "PerformerLiabilityLedger_amount_nonzero" CHECK ("amountKopecks" <> 0)
);

CREATE UNIQUE INDEX "PerformerLiabilityLedger_idempotencyKey_key" ON "PerformerLiabilityLedger"("idempotencyKey");
CREATE INDEX "PerformerLiabilityLedger_liabilityId_createdAt_idx" ON "PerformerLiabilityLedger"("liabilityId", "createdAt");
CREATE INDEX "PerformerLiabilityLedger_costEventId_idx" ON "PerformerLiabilityLedger"("costEventId");
ALTER TABLE "PerformerLiabilityLedger" ADD CONSTRAINT "PerformerLiabilityLedger_liabilityId_fkey"
  FOREIGN KEY ("liabilityId") REFERENCES "PerformerLiability"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "PerformerLiabilityLedger" ADD CONSTRAINT "PerformerLiabilityLedger_costEventId_fkey"
  FOREIGN KEY ("costEventId") REFERENCES "CostEvent"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
