-- =====================================================================
-- DRAFT ONLY — NOT AUTHORIZED TO APPLY
-- FIN-R01S1-A / proposed FIN-R01S1-B limited core additive migration
-- Candidate baseline a136, FIN-R01S1-A docs. No Prisma schema or database
-- was changed by S1-A. Reviewer/Vera + separate S1-B GO required before
-- generating/applying this SQL. Generated Prisma migration may differ in
-- constraint/index names; verify actual baseline index names before use.
-- =====================================================================
-- Scope: ContractObligation, AcceptanceAllocation, RevenueRecognition,
-- CostEvent, CostRecognition, FinancialCommand. Also relaxes existing
-- AcceptanceAct projectId uniqueness to permit multiple acts per project.
-- Deferred: inventory/WIP/workshop/cash application/performer liability/
-- suspense/adjustment/claim/opening/migration tables (later packages).
BEGIN;

-- Enums (draft creates if absent)
DO $$ BEGIN
  CREATE TYPE "LedgerEntryType" AS ENUM ('ORIGINAL','REVERSAL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "CostLocation" AS ENUM ('WIP','COGS');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "CostClass" AS ENUM ('MATERIALS','DELIVERY','INSTALLATION','DESIGNER_BONUS','DIRECT_LABOR','CLAIM_MATERIAL','CLAIM_WORK','WARRANTY','SCRAP','OTHER_APPROVED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "CostSourceType" AS ENUM ('MATERIAL_CONSUMPTION','DELIVERY_PERFORMED','INSTALLATION_PERFORMED','DESIGNER_BONUS_EARNED','DIRECT_LABOR_TIME','CLAIM_COST','SCRAP','OTHER_APPROVED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ContractObligation
CREATE TABLE "ContractObligation" (
  "id" TEXT NOT NULL,
  "contractId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "title" TEXT,
  "amountKopecks" BIGINT NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'RUB',
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "ContractObligation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ContractObligation_amount_positive" CHECK ("amountKopecks" > 0),
  CONSTRAINT "ContractObligation_currency_rub" CHECK ("currency" = 'RUB'),
  CONSTRAINT "ContractObligation_status_check" CHECK ("status" IN ('OPEN','PARTIAL','FULFILLED','CANCELLED'))
);
CREATE UNIQUE INDEX "ContractObligation_contractId_code_key" ON "ContractObligation"("contractId","code");
CREATE INDEX "ContractObligation_projectId_status_idx" ON "ContractObligation"("projectId","status");
ALTER TABLE "ContractObligation" ADD CONSTRAINT "ContractObligation_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ContractObligation" ADD CONSTRAINT "ContractObligation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AcceptanceAct: multiple acts per project. Existing one-act-per-project unique is relaxed.
-- VERIFY actual generated index name in baseline; only drop the unique on projectId alone.
DROP INDEX IF EXISTS "AcceptanceAct_projectId_key";
CREATE UNIQUE INDEX IF NOT EXISTS "AcceptanceAct_projectId_number_key" ON "AcceptanceAct"("projectId","number");

-- AcceptanceAllocation
CREATE TABLE "AcceptanceAllocation" (
  "id" TEXT NOT NULL,
  "acceptanceActId" TEXT NOT NULL,
  "obligationId" TEXT NOT NULL,
  "amountKopecks" BIGINT NOT NULL,
  "scopeDescription" TEXT,
  "createdByUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AcceptanceAllocation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AcceptanceAllocation_amount_positive" CHECK ("amountKopecks" > 0)
);
CREATE UNIQUE INDEX "AcceptanceAllocation_act_obligation_key" ON "AcceptanceAllocation"("acceptanceActId","obligationId");
CREATE INDEX "AcceptanceAllocation_obligation_idx" ON "AcceptanceAllocation"("obligationId");
ALTER TABLE "AcceptanceAllocation" ADD CONSTRAINT "AcceptanceAllocation_act_fkey" FOREIGN KEY ("acceptanceActId") REFERENCES "AcceptanceAct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AcceptanceAllocation" ADD CONSTRAINT "AcceptanceAllocation_obligation_fkey" FOREIGN KEY ("obligationId") REFERENCES "ContractObligation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AcceptanceAllocation" ADD CONSTRAINT "AcceptanceAllocation_createdBy_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RevenueRecognition (append-only signed rows)
CREATE TABLE "RevenueRecognition" (
  "id" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "acceptanceActId" TEXT NOT NULL,
  "allocationId" TEXT NOT NULL,
  "recognitionGeneration" INTEGER NOT NULL DEFAULT 1,
  "amountKopecks" BIGINT NOT NULL,
  "entryType" "LedgerEntryType" NOT NULL,
  "reversalOfId" TEXT,
  "reasonCode" TEXT,
  "businessDate" DATE NOT NULL,
  "periodKey" CHAR(7) NOT NULL,
  "occurredAt" TIMESTAMPTZ(6) NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RevenueRecognition_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RevenueRecognition_generation_positive" CHECK ("recognitionGeneration" > 0),
  CONSTRAINT "RevenueRecognition_signed_amount" CHECK (("entryType"='ORIGINAL' AND "amountKopecks">0) OR ("entryType"='REVERSAL' AND "amountKopecks"<0 AND "reversalOfId" IS NOT NULL)),
  CONSTRAINT "RevenueRecognition_original_no_reversal" CHECK ("entryType"<>'ORIGINAL' OR "reversalOfId" IS NULL),
  CONSTRAINT "RevenueRecognition_period_format" CHECK ("periodKey" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
CREATE UNIQUE INDEX "RevenueRecognition_original_key" ON "RevenueRecognition"("acceptanceActId","allocationId","recognitionGeneration") WHERE "entryType"='ORIGINAL';
CREATE UNIQUE INDEX "RevenueRecognition_idempotency_key" ON "RevenueRecognition"("idempotencyKey");
CREATE UNIQUE INDEX "RevenueRecognition_reversalOf_key" ON "RevenueRecognition"("reversalOfId") WHERE "reversalOfId" IS NOT NULL;
CREATE INDEX "RevenueRecognition_project_date_idx" ON "RevenueRecognition"("projectId","businessDate");
CREATE INDEX "RevenueRecognition_period_idx" ON "RevenueRecognition"("periodKey","projectId");
CREATE INDEX "RevenueRecognition_allocation_idx" ON "RevenueRecognition"("allocationId");
ALTER TABLE "RevenueRecognition" ADD CONSTRAINT "RevenueRecognition_project_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RevenueRecognition" ADD CONSTRAINT "RevenueRecognition_act_fkey" FOREIGN KEY ("acceptanceActId") REFERENCES "AcceptanceAct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RevenueRecognition" ADD CONSTRAINT "RevenueRecognition_allocation_fkey" FOREIGN KEY ("allocationId") REFERENCES "AcceptanceAllocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RevenueRecognition" ADD CONSTRAINT "RevenueRecognition_reversal_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "RevenueRecognition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RevenueRecognition" ADD CONSTRAINT "RevenueRecognition_createdBy_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CostEvent (append-only signed economic source rows)
CREATE TABLE "CostEvent" (
  "id" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "allocationId" TEXT,
  "costClass" "CostClass" NOT NULL,
  "sourceType" "CostSourceType" NOT NULL,
  "sourceId" TEXT NOT NULL,
  "sourceRevision" INTEGER NOT NULL DEFAULT 1,
  "amountKopecks" BIGINT NOT NULL,
  "entryType" "LedgerEntryType" NOT NULL,
  "reversalOfId" TEXT,
  "occurredAt" TIMESTAMPTZ(6) NOT NULL,
  "businessDate" DATE NOT NULL,
  "periodKey" CHAR(7) NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CostEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CostEvent_sourceRevision_positive" CHECK ("sourceRevision" > 0),
  CONSTRAINT "CostEvent_signed_amount" CHECK (("entryType"='ORIGINAL' AND "amountKopecks">0) OR ("entryType"='REVERSAL' AND "amountKopecks"<0 AND "reversalOfId" IS NOT NULL)),
  CONSTRAINT "CostEvent_original_no_reversal" CHECK ("entryType"<>'ORIGINAL' OR "reversalOfId" IS NULL),
  CONSTRAINT "CostEvent_period_format" CHECK ("periodKey" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
CREATE UNIQUE INDEX "CostEvent_original_natural_key" ON "CostEvent"("sourceType","sourceId","sourceRevision") WHERE "entryType"='ORIGINAL';
CREATE UNIQUE INDEX "CostEvent_idempotency_key" ON "CostEvent"("idempotencyKey");
CREATE UNIQUE INDEX "CostEvent_reversalOf_key" ON "CostEvent"("reversalOfId") WHERE "reversalOfId" IS NOT NULL;
CREATE INDEX "CostEvent_project_date_idx" ON "CostEvent"("projectId","businessDate");
CREATE INDEX "CostEvent_allocation_source_idx" ON "CostEvent"("allocationId","sourceType","sourceId");
CREATE INDEX "CostEvent_period_idx" ON "CostEvent"("periodKey","projectId");
ALTER TABLE "CostEvent" ADD CONSTRAINT "CostEvent_project_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CostEvent" ADD CONSTRAINT "CostEvent_allocation_fkey" FOREIGN KEY ("allocationId") REFERENCES "AcceptanceAllocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CostEvent" ADD CONSTRAINT "CostEvent_reversal_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "CostEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CostEvent" ADD CONSTRAINT "CostEvent_createdBy_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CostRecognition (append-only signed WIP/COGS postings)
CREATE TABLE "CostRecognition" (
  "id" TEXT NOT NULL,
  "costEventId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "allocationId" TEXT,
  "costClass" "CostClass" NOT NULL,
  "location" "CostLocation" NOT NULL,
  "amountKopecks" BIGINT NOT NULL,
  "entryType" "LedgerEntryType" NOT NULL,
  "reversalOfId" TEXT,
  "revenueRecognitionId" TEXT,
  "businessDate" DATE NOT NULL,
  "periodKey" CHAR(7) NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CostRecognition_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CostRecognition_signed_amount" CHECK (("entryType"='ORIGINAL' AND "amountKopecks">0) OR ("entryType"='REVERSAL' AND "amountKopecks"<0 AND "reversalOfId" IS NOT NULL)),
  CONSTRAINT "CostRecognition_original_no_reversal" CHECK ("entryType"<>'ORIGINAL' OR "reversalOfId" IS NULL),
  CONSTRAINT "CostRecognition_period_format" CHECK ("periodKey" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
CREATE UNIQUE INDEX "CostRecognition_idempotency_key" ON "CostRecognition"("idempotencyKey");
CREATE UNIQUE INDEX "CostRecognition_reversalOf_key" ON "CostRecognition"("reversalOfId") WHERE "reversalOfId" IS NOT NULL;
CREATE UNIQUE INDEX "CostRecognition_release_key" ON "CostRecognition"("costEventId","revenueRecognitionId","location") WHERE "entryType"='ORIGINAL' AND "revenueRecognitionId" IS NOT NULL;
CREATE INDEX "CostRecognition_project_idx" ON "CostRecognition"("projectId","allocationId","location","businessDate");
CREATE INDEX "CostRecognition_period_idx" ON "CostRecognition"("periodKey","location","projectId");
CREATE INDEX "CostRecognition_costEvent_idx" ON "CostRecognition"("costEventId");
CREATE INDEX "CostRecognition_revenue_idx" ON "CostRecognition"("revenueRecognitionId");
ALTER TABLE "CostRecognition" ADD CONSTRAINT "CostRecognition_costEvent_fkey" FOREIGN KEY ("costEventId") REFERENCES "CostEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CostRecognition" ADD CONSTRAINT "CostRecognition_project_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CostRecognition" ADD CONSTRAINT "CostRecognition_allocation_fkey" FOREIGN KEY ("allocationId") REFERENCES "AcceptanceAllocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CostRecognition" ADD CONSTRAINT "CostRecognition_revenue_fkey" FOREIGN KEY ("revenueRecognitionId") REFERENCES "RevenueRecognition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CostRecognition" ADD CONSTRAINT "CostRecognition_reversal_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "CostRecognition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CostRecognition" ADD CONSTRAINT "CostRecognition_createdBy_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- FinancialCommand/idempotency registry: C4 lock rank, mutable result columns only
CREATE TABLE "FinancialCommand" (
  "idempotencyKey" TEXT NOT NULL,
  "commandType" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "resultKind" TEXT,
  "resultId" TEXT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FinancialCommand_pkey" PRIMARY KEY ("idempotencyKey"),
  CONSTRAINT "FinancialCommand_nonempty" CHECK (char_length("idempotencyKey")>0 AND char_length("commandType")>0 AND char_length("requestHash")>0)
);
CREATE INDEX "FinancialCommand_actor_created_idx" ON "FinancialCommand"("actorId","createdAt");
CREATE INDEX "FinancialCommand_result_idx" ON "FinancialCommand"("commandType","resultId");
ALTER TABLE "FinancialCommand" ADD CONSTRAINT "FinancialCommand_actor_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Append-only guard for ledgers (FinancialCommand result update intentionally allowed)
CREATE OR REPLACE FUNCTION finance_append_only_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Financial ledger table % is append-only; use reversal/correction rows', TG_TABLE_NAME;
END;
$$;
CREATE TRIGGER "RevenueRecognition_append_only" BEFORE UPDATE OR DELETE ON "RevenueRecognition" FOR EACH ROW EXECUTE FUNCTION finance_append_only_guard();
CREATE TRIGGER "CostEvent_append_only" BEFORE UPDATE OR DELETE ON "CostEvent" FOR EACH ROW EXECUTE FUNCTION finance_append_only_guard();
CREATE TRIGGER "CostRecognition_append_only" BEFORE UPDATE OR DELETE ON "CostRecognition" FOR EACH ROW EXECUTE FUNCTION finance_append_only_guard();

-- NOTE: period guard/businessDate triggers, sum/allocation caps, release/consistency
-- checks, and immutable source revisions require reviewed implementation (triggers/
-- service + tests) in S1-B; this draft only covers table-level sign checks/unique.

COMMIT;
-- END DRAFT ONLY. DO NOT APPLY WITHOUT VERA OWNER SEPARATE S1-B GO.
