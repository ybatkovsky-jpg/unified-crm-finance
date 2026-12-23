-- CreateEnum
CREATE TYPE "FinanceEntryType" AS ENUM ('ORIGINAL', 'REVERSAL');

-- CreateEnum
CREATE TYPE "FinanceCostClass" AS ENUM ('MATERIALS', 'DELIVERY', 'INSTALLATION', 'DESIGNER_BONUS', 'DIRECT_LABOR', 'CLAIM_MATERIAL', 'CLAIM_WORK', 'WARRANTY', 'SCRAP', 'OTHER_APPROVED');

-- CreateEnum
CREATE TYPE "FinanceCostSourceType" AS ENUM ('MATERIAL_CONSUMPTION', 'DELIVERY_PERFORMED', 'INSTALLATION_PERFORMED', 'DESIGNER_BONUS_EARNED', 'DIRECT_LABOR_TIME', 'CLAIM_COST', 'SCRAP', 'OTHER_APPROVED');

-- CreateEnum
CREATE TYPE "FinanceCostLocation" AS ENUM ('WIP', 'COGS');

-- CreateEnum
CREATE TYPE "FinanceCommandStatus" AS ENUM ('IN_PROGRESS', 'POSTED');

-- CreateTable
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

    CONSTRAINT "ContractObligation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AcceptanceAllocation" (
    "id" TEXT NOT NULL,
    "acceptanceActId" TEXT NOT NULL,
    "obligationId" TEXT NOT NULL,
    "amountKopecks" BIGINT NOT NULL,
    "scopeDescription" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AcceptanceAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RevenueRecognition" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "acceptanceActId" TEXT NOT NULL,
    "allocationId" TEXT NOT NULL,
    "recognitionGeneration" INTEGER NOT NULL DEFAULT 1,
    "amountKopecks" BIGINT NOT NULL,
    "entryType" "FinanceEntryType" NOT NULL,
    "reversalOfId" TEXT,
    "reasonCode" TEXT,
    "businessDate" DATE NOT NULL,
    "periodKey" CHAR(7) NOT NULL,
    "occurredAt" TIMESTAMPTZ(6) NOT NULL,
    "commandKey" TEXT NOT NULL,
    "entryKey" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RevenueRecognition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CostEvent" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "allocationId" TEXT,
    "costClass" "FinanceCostClass" NOT NULL,
    "sourceType" "FinanceCostSourceType" NOT NULL,
    "sourceId" TEXT NOT NULL,
    "sourceRevision" INTEGER NOT NULL DEFAULT 1,
    "amountKopecks" BIGINT NOT NULL,
    "entryType" "FinanceEntryType" NOT NULL,
    "reversalOfId" TEXT,
    "occurredAt" TIMESTAMPTZ(6) NOT NULL,
    "businessDate" DATE NOT NULL,
    "periodKey" CHAR(7) NOT NULL,
    "commandKey" TEXT NOT NULL,
    "entryKey" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CostEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CostRecognition" (
    "id" TEXT NOT NULL,
    "costEventId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "allocationId" TEXT,
    "costClass" "FinanceCostClass" NOT NULL,
    "location" "FinanceCostLocation" NOT NULL,
    "amountKopecks" BIGINT NOT NULL,
    "entryType" "FinanceEntryType" NOT NULL,
    "reversalOfId" TEXT,
    "revenueRecognitionId" TEXT,
    "businessDate" DATE NOT NULL,
    "periodKey" CHAR(7) NOT NULL,
    "commandKey" TEXT NOT NULL,
    "entryKey" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CostRecognition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinancialCommand" (
    "idempotencyKey" TEXT NOT NULL,
    "commandType" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "scopeKind" TEXT NOT NULL,
    "scopeId" TEXT,
    "projectId" TEXT,
    "requestHash" TEXT NOT NULL,
    "status" "FinanceCommandStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "resultKind" TEXT,
    "resultId" TEXT,
    "resultJson" JSONB,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    "completedAt" TIMESTAMPTZ(6),

    CONSTRAINT "FinancialCommand_pkey" PRIMARY KEY ("idempotencyKey")
);

-- CreateIndex
CREATE INDEX "ContractObligation_projectId_status_idx" ON "ContractObligation"("projectId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ContractObligation_contractId_code_key" ON "ContractObligation"("contractId", "code");

-- CreateIndex
CREATE INDEX "AcceptanceAllocation_obligationId_idx" ON "AcceptanceAllocation"("obligationId");

-- CreateIndex
CREATE UNIQUE INDEX "AcceptanceAllocation_acceptanceActId_obligationId_key" ON "AcceptanceAllocation"("acceptanceActId", "obligationId");

-- CreateIndex
CREATE UNIQUE INDEX "RevenueRecognition_reversalOfId_key" ON "RevenueRecognition"("reversalOfId");

-- CreateIndex
CREATE UNIQUE INDEX "RevenueRecognition_entryKey_key" ON "RevenueRecognition"("entryKey");

-- CreateIndex
CREATE INDEX "RevenueRecognition_projectId_businessDate_idx" ON "RevenueRecognition"("projectId", "businessDate");

-- CreateIndex
CREATE INDEX "RevenueRecognition_periodKey_projectId_idx" ON "RevenueRecognition"("periodKey", "projectId");

-- CreateIndex
CREATE INDEX "RevenueRecognition_allocationId_idx" ON "RevenueRecognition"("allocationId");

-- CreateIndex
CREATE INDEX "RevenueRecognition_commandKey_idx" ON "RevenueRecognition"("commandKey");

-- CreateIndex
CREATE UNIQUE INDEX "CostEvent_reversalOfId_key" ON "CostEvent"("reversalOfId");

-- CreateIndex
CREATE UNIQUE INDEX "CostEvent_entryKey_key" ON "CostEvent"("entryKey");

-- CreateIndex
CREATE INDEX "CostEvent_projectId_businessDate_idx" ON "CostEvent"("projectId", "businessDate");

-- CreateIndex
CREATE INDEX "CostEvent_allocationId_sourceType_sourceId_idx" ON "CostEvent"("allocationId", "sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "CostEvent_periodKey_projectId_idx" ON "CostEvent"("periodKey", "projectId");

-- CreateIndex
CREATE INDEX "CostEvent_commandKey_idx" ON "CostEvent"("commandKey");

-- CreateIndex
CREATE INDEX "CostEvent_sourceType_sourceId_sourceRevision_idx" ON "CostEvent"("sourceType", "sourceId", "sourceRevision");

-- CreateIndex
CREATE UNIQUE INDEX "CostRecognition_reversalOfId_key" ON "CostRecognition"("reversalOfId");

-- CreateIndex
CREATE UNIQUE INDEX "CostRecognition_entryKey_key" ON "CostRecognition"("entryKey");

-- CreateIndex
CREATE INDEX "CostRecognition_projectId_allocationId_location_businessDat_idx" ON "CostRecognition"("projectId", "allocationId", "location", "businessDate");

-- CreateIndex
CREATE INDEX "CostRecognition_periodKey_location_projectId_idx" ON "CostRecognition"("periodKey", "location", "projectId");

-- CreateIndex
CREATE INDEX "CostRecognition_costEventId_idx" ON "CostRecognition"("costEventId");

-- CreateIndex
CREATE INDEX "CostRecognition_revenueRecognitionId_idx" ON "CostRecognition"("revenueRecognitionId");

-- CreateIndex
CREATE INDEX "CostRecognition_commandKey_idx" ON "CostRecognition"("commandKey");

-- CreateIndex
CREATE INDEX "FinancialCommand_actorId_createdAt_idx" ON "FinancialCommand"("actorId", "createdAt");

-- CreateIndex
CREATE INDEX "FinancialCommand_commandType_resultId_idx" ON "FinancialCommand"("commandType", "resultId");

-- CreateIndex
CREATE INDEX "FinancialCommand_scopeKind_scopeId_idx" ON "FinancialCommand"("scopeKind", "scopeId");

-- CreateIndex
CREATE INDEX "FinancialCommand_projectId_createdAt_idx" ON "FinancialCommand"("projectId", "createdAt");

-- AddForeignKey
ALTER TABLE "ContractObligation" ADD CONSTRAINT "ContractObligation_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ContractObligation" ADD CONSTRAINT "ContractObligation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AcceptanceAllocation" ADD CONSTRAINT "AcceptanceAllocation_acceptanceActId_fkey" FOREIGN KEY ("acceptanceActId") REFERENCES "AcceptanceAct"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AcceptanceAllocation" ADD CONSTRAINT "AcceptanceAllocation_obligationId_fkey" FOREIGN KEY ("obligationId") REFERENCES "ContractObligation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "RevenueRecognition" ADD CONSTRAINT "RevenueRecognition_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "RevenueRecognition" ADD CONSTRAINT "RevenueRecognition_acceptanceActId_fkey" FOREIGN KEY ("acceptanceActId") REFERENCES "AcceptanceAct"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "RevenueRecognition" ADD CONSTRAINT "RevenueRecognition_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES "AcceptanceAllocation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "RevenueRecognition" ADD CONSTRAINT "RevenueRecognition_commandKey_fkey" FOREIGN KEY ("commandKey") REFERENCES "FinancialCommand"("idempotencyKey") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "RevenueRecognition" ADD CONSTRAINT "RevenueRecognition_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "RevenueRecognition"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CostEvent" ADD CONSTRAINT "CostEvent_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CostEvent" ADD CONSTRAINT "CostEvent_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES "AcceptanceAllocation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CostEvent" ADD CONSTRAINT "CostEvent_commandKey_fkey" FOREIGN KEY ("commandKey") REFERENCES "FinancialCommand"("idempotencyKey") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CostEvent" ADD CONSTRAINT "CostEvent_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "CostEvent"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CostRecognition" ADD CONSTRAINT "CostRecognition_costEventId_fkey" FOREIGN KEY ("costEventId") REFERENCES "CostEvent"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CostRecognition" ADD CONSTRAINT "CostRecognition_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CostRecognition" ADD CONSTRAINT "CostRecognition_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES "AcceptanceAllocation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CostRecognition" ADD CONSTRAINT "CostRecognition_revenueRecognitionId_fkey" FOREIGN KEY ("revenueRecognitionId") REFERENCES "RevenueRecognition"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CostRecognition" ADD CONSTRAINT "CostRecognition_commandKey_fkey" FOREIGN KEY ("commandKey") REFERENCES "FinancialCommand"("idempotencyKey") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CostRecognition" ADD CONSTRAINT "CostRecognition_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "CostRecognition"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "FinancialCommand" ADD CONSTRAINT "FinancialCommand_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "FinancialCommand" ADD CONSTRAINT "FinancialCommand_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- =====================================================================
-- FIN-R01S1-B1 hand-authored integrity layer (reviewed against S1B-COR-01..08).
-- Prisma generated new tables/enums/FKs only; no existing AcceptanceAct uniqueness changed.
-- =====================================================================

ALTER TABLE "ContractObligation"
  ADD CONSTRAINT "fin_b1_obligation_amount_positive" CHECK ("amountKopecks" > 0),
  ADD CONSTRAINT "fin_b1_obligation_currency_rub" CHECK ("currency" = 'RUB'),
  ADD CONSTRAINT "fin_b1_obligation_status_valid" CHECK ("status" IN ('OPEN','PARTIAL','FULFILLED','CANCELLED')),
  ADD CONSTRAINT "fin_b1_obligation_code_nonempty" CHECK (btrim("code") <> '');
ALTER TABLE "AcceptanceAllocation"
  ADD CONSTRAINT "fin_b1_allocation_amount_positive" CHECK ("amountKopecks" > 0);
ALTER TABLE "RevenueRecognition"
  ADD CONSTRAINT "fin_b1_revenue_signed_shape" CHECK (
    ("entryType" = 'ORIGINAL' AND "amountKopecks" > 0 AND "reversalOfId" IS NULL)
    OR ("entryType" = 'REVERSAL' AND "amountKopecks" < 0 AND "reversalOfId" IS NOT NULL)),
  ADD CONSTRAINT "fin_b1_revenue_generation_positive" CHECK ("recognitionGeneration" > 0),
  ADD CONSTRAINT "fin_b1_revenue_period_format" CHECK ("periodKey" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  ADD CONSTRAINT "fin_b1_revenue_keys_nonempty" CHECK (btrim("commandKey") <> '' AND btrim("entryKey") <> ''),
  ADD CONSTRAINT "fin_b1_revenue_reversal_reason" CHECK ("entryType" <> 'REVERSAL' OR ("reasonCode" IS NOT NULL AND btrim("reasonCode") <> ''));
ALTER TABLE "CostEvent"
  ADD CONSTRAINT "fin_b1_cost_event_signed_shape" CHECK (
    ("entryType" = 'ORIGINAL' AND "amountKopecks" > 0 AND "reversalOfId" IS NULL)
    OR ("entryType" = 'REVERSAL' AND "amountKopecks" < 0 AND "reversalOfId" IS NOT NULL)),
  ADD CONSTRAINT "fin_b1_cost_event_revision_positive" CHECK ("sourceRevision" > 0),
  ADD CONSTRAINT "fin_b1_cost_event_period_format" CHECK ("periodKey" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  ADD CONSTRAINT "fin_b1_cost_event_source_nonempty" CHECK (btrim("sourceId") <> ''),
  ADD CONSTRAINT "fin_b1_cost_event_keys_nonempty" CHECK (btrim("commandKey") <> '' AND btrim("entryKey") <> '');
ALTER TABLE "CostRecognition"
  ADD CONSTRAINT "fin_b1_cost_recognition_signed_shape" CHECK (
    "amountKopecks" <> 0 AND (
      ("entryType" = 'ORIGINAL' AND "reversalOfId" IS NULL)
      OR ("entryType" = 'REVERSAL' AND "reversalOfId" IS NOT NULL))),
  ADD CONSTRAINT "fin_b1_cost_recognition_period_format" CHECK ("periodKey" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  ADD CONSTRAINT "fin_b1_cost_recognition_keys_nonempty" CHECK (btrim("commandKey") <> '' AND btrim("entryKey") <> '');
ALTER TABLE "FinancialCommand"
  ADD CONSTRAINT "fin_b1_command_fields_nonempty" CHECK (
    btrim("idempotencyKey") <> '' AND btrim("commandType") <> ''
    AND btrim("actorId") <> '' AND btrim("requestHash") <> '' AND btrim("scopeKind") <> ''),
  ADD CONSTRAINT "fin_b1_command_scope_valid" CHECK ("scopeKind" IN ('PROJECT','CONTRACT','PERIOD','GLOBAL')),
  ADD CONSTRAINT "fin_b1_command_project_scope" CHECK ("scopeKind" <> 'PROJECT' OR "projectId" IS NOT NULL),
  ADD CONSTRAINT "fin_b1_command_status_completed" CHECK (
    ("status" = 'IN_PROGRESS' AND "completedAt" IS NULL)
    OR ("status" = 'POSTED' AND "completedAt" IS NOT NULL AND "resultJson" IS NOT NULL));

-- Natural-source uniqueness only for ORIGINAL rows (a reversal is a separate linked row).
CREATE UNIQUE INDEX "fin_b1_revenue_original_key"
  ON "RevenueRecognition"("acceptanceActId","allocationId","recognitionGeneration") WHERE "entryType" = 'ORIGINAL';
CREATE UNIQUE INDEX "fin_b1_cost_event_original_source_key"
  ON "CostEvent"("sourceType","sourceId","sourceRevision") WHERE "entryType" = 'ORIGINAL';
-- One release posting per cost event/revenue/location; raw partial unique not expressible in Prisma schema.
CREATE UNIQUE INDEX "fin_b1_cost_recognition_release_key"
  ON "CostRecognition"("costEventId","revenueRecognitionId","location")
  WHERE "entryType" = 'ORIGINAL' AND "revenueRecognitionId" IS NOT NULL;

-- S1B-COR-02: every project-scoped finance link must stay within one project.
CREATE FUNCTION finance_b1_validate_obligation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE project_contract text;
BEGIN
  SELECT p."contractId" INTO project_contract FROM "Project" p WHERE p.id = NEW."projectId";
  IF NOT FOUND OR project_contract IS DISTINCT FROM NEW."contractId" THEN
    RAISE EXCEPTION 'FIN_B1_CROSS_PROJECT: ContractObligation project/contract mismatch' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_b1_obligation_scope BEFORE INSERT OR UPDATE ON "ContractObligation"
  FOR EACH ROW EXECUTE FUNCTION finance_b1_validate_obligation();

CREATE FUNCTION finance_b1_validate_allocation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE act_project text; obligation_project text; obligation_amount bigint; used bigint;
BEGIN
  SELECT a."projectId" INTO act_project FROM "AcceptanceAct" a WHERE a.id = NEW."acceptanceActId";
  SELECT o."projectId", o."amountKopecks" INTO obligation_project, obligation_amount
    FROM "ContractObligation" o WHERE o.id = NEW."obligationId";
  IF act_project IS NULL OR obligation_project IS NULL OR act_project <> obligation_project THEN
    RAISE EXCEPTION 'FIN_B1_CROSS_PROJECT: AcceptanceAllocation act/obligation project mismatch' USING ERRCODE = '23514';
  END IF;
  SELECT COALESCE(SUM(a."amountKopecks"),0) INTO used FROM "AcceptanceAllocation" a
    WHERE a."obligationId" = NEW."obligationId" AND (TG_OP = 'INSERT' OR a.id <> NEW.id);
  IF used + NEW."amountKopecks" > obligation_amount THEN
    RAISE EXCEPTION 'FIN_B1_ALLOCATION_EXCEEDS_OBLIGATION' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_b1_allocation_scope BEFORE INSERT OR UPDATE ON "AcceptanceAllocation"
  FOR EACH ROW EXECUTE FUNCTION finance_b1_validate_allocation();

-- S1B-COR-03: reversal must reference ORIGINAL in the same scope and exact negative amount.
CREATE FUNCTION finance_b1_validate_revenue() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE alloc_act text; alloc_project text; act_project text; cmd_project text; cmd_status "FinanceCommandStatus";
DECLARE orig_entry "FinanceEntryType"; orig_project text; orig_act text; orig_alloc text; orig_gen integer; orig_amount bigint;
BEGIN
  SELECT al."acceptanceActId" INTO alloc_act FROM "AcceptanceAllocation" al WHERE al.id = NEW."allocationId";
  SELECT a."projectId" INTO alloc_project FROM "AcceptanceAct" a WHERE a.id = alloc_act;
  SELECT a."projectId" INTO act_project FROM "AcceptanceAct" a WHERE a.id = NEW."acceptanceActId";
  IF alloc_act IS NULL OR alloc_act <> NEW."acceptanceActId" OR alloc_project <> NEW."projectId" OR act_project <> NEW."projectId" THEN
    RAISE EXCEPTION 'FIN_B1_CROSS_PROJECT: RevenueRecognition project/act/allocation mismatch' USING ERRCODE = '23514';
  END IF;
  SELECT c."projectId", c."status" INTO cmd_project, cmd_status FROM "FinancialCommand" c WHERE c."idempotencyKey" = NEW."commandKey";
  IF cmd_project IS NULL OR cmd_project <> NEW."projectId" THEN
    RAISE EXCEPTION 'FIN_B1_CROSS_PROJECT: RevenueRecognition command project mismatch' USING ERRCODE = '23514';
  END IF;
  IF cmd_status <> 'IN_PROGRESS' THEN
    RAISE EXCEPTION 'FIN_B1_COMMAND_NOT_OPEN: ledger rows require an open command' USING ERRCODE = '23514';
  END IF;
  IF NEW."entryType" = 'REVERSAL' THEN
    SELECT r."entryType", r."projectId", r."acceptanceActId", r."allocationId", r."recognitionGeneration", r."amountKopecks"
      INTO orig_entry, orig_project, orig_act, orig_alloc, orig_gen, orig_amount
      FROM "RevenueRecognition" r WHERE r.id = NEW."reversalOfId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'FIN_B1_REVERSAL_MISSING: original revenue row not found' USING ERRCODE = '23514';
    END IF;
    IF orig_entry <> 'ORIGINAL' OR orig_project <> NEW."projectId" OR orig_act <> NEW."acceptanceActId"
       OR orig_alloc <> NEW."allocationId" OR orig_gen <> NEW."recognitionGeneration"
       OR NEW."amountKopecks" <> -orig_amount THEN
      RAISE EXCEPTION 'FIN_B1_REVERSAL_INVALID: revenue reversal must reference original same scope/exact opposite amount' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_b1_revenue_validate BEFORE INSERT ON "RevenueRecognition"
  FOR EACH ROW EXECUTE FUNCTION finance_b1_validate_revenue();

CREATE FUNCTION finance_b1_validate_cost_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE alloc_project text; cmd_project text; cmd_status "FinanceCommandStatus";
DECLARE orig_entry "FinanceEntryType"; orig_project text; orig_class "FinanceCostClass"; orig_source "FinanceCostSourceType";
DECLARE orig_source_id text; orig_revision integer; orig_alloc text; orig_amount bigint;
BEGIN
  IF NEW."allocationId" IS NOT NULL THEN
    SELECT act."projectId" INTO alloc_project
      FROM "AcceptanceAllocation" al JOIN "AcceptanceAct" act ON act.id = al."acceptanceActId"
      WHERE al.id = NEW."allocationId";
    IF alloc_project IS NULL OR alloc_project <> NEW."projectId" THEN
      RAISE EXCEPTION 'FIN_B1_CROSS_PROJECT: CostEvent allocation project mismatch' USING ERRCODE = '23514';
    END IF;
  END IF;
  SELECT c."projectId", c."status" INTO cmd_project, cmd_status FROM "FinancialCommand" c WHERE c."idempotencyKey" = NEW."commandKey";
  IF cmd_project IS NULL OR cmd_project <> NEW."projectId" THEN
    RAISE EXCEPTION 'FIN_B1_CROSS_PROJECT: CostEvent command project mismatch' USING ERRCODE = '23514';
  END IF;
  IF cmd_status <> 'IN_PROGRESS' THEN
    RAISE EXCEPTION 'FIN_B1_COMMAND_NOT_OPEN: ledger rows require an open command' USING ERRCODE = '23514';
  END IF;
  IF NEW."entryType" = 'REVERSAL' THEN
    SELECT e."entryType", e."projectId", e."costClass", e."sourceType", e."sourceId", e."sourceRevision", e."allocationId", e."amountKopecks"
      INTO orig_entry, orig_project, orig_class, orig_source, orig_source_id, orig_revision, orig_alloc, orig_amount
      FROM "CostEvent" e WHERE e.id = NEW."reversalOfId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'FIN_B1_REVERSAL_MISSING: original cost event not found' USING ERRCODE = '23514';
    END IF;
    IF orig_entry <> 'ORIGINAL' OR orig_project <> NEW."projectId" OR orig_class <> NEW."costClass"
       OR orig_source <> NEW."sourceType" OR orig_source_id <> NEW."sourceId" OR orig_revision <> NEW."sourceRevision"
       OR orig_alloc IS DISTINCT FROM NEW."allocationId" OR NEW."amountKopecks" <> -orig_amount THEN
      RAISE EXCEPTION 'FIN_B1_REVERSAL_INVALID: cost event reversal must reference original same scope/exact opposite amount' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_b1_cost_event_validate BEFORE INSERT ON "CostEvent"
  FOR EACH ROW EXECUTE FUNCTION finance_b1_validate_cost_event();

CREATE FUNCTION finance_b1_validate_cost_recognition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ce_project text; ce_alloc text; ce_class "FinanceCostClass";
DECLARE rr_project text; rr_alloc text; cmd_project text; cmd_status "FinanceCommandStatus";
DECLARE orig_entry "FinanceEntryType"; orig_project text; orig_event text; orig_alloc text; orig_class "FinanceCostClass";
DECLARE orig_location "FinanceCostLocation"; orig_revenue text; orig_amount bigint;
BEGIN
  SELECT e."projectId", e."allocationId", e."costClass" INTO ce_project, ce_alloc, ce_class FROM "CostEvent" e WHERE e.id = NEW."costEventId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FIN_B1_COST_RECOGNITION_SCOPE: cost event missing' USING ERRCODE = '23514';
  END IF;
  IF ce_project <> NEW."projectId" OR ce_class <> NEW."costClass" OR ce_alloc IS DISTINCT FROM NEW."allocationId" THEN
    RAISE EXCEPTION 'FIN_B1_CROSS_PROJECT: CostRecognition does not match cost event project/allocation/class' USING ERRCODE = '23514';
  END IF;
  IF NEW."revenueRecognitionId" IS NOT NULL THEN
    SELECT r."projectId", r."allocationId" INTO rr_project, rr_alloc FROM "RevenueRecognition" r WHERE r.id = NEW."revenueRecognitionId";
    IF rr_project IS NULL OR rr_project <> NEW."projectId" OR rr_alloc IS DISTINCT FROM NEW."allocationId" THEN
      RAISE EXCEPTION 'FIN_B1_CROSS_PROJECT: CostRecognition revenue link project/allocation mismatch' USING ERRCODE = '23514';
    END IF;
  END IF;
  SELECT c."projectId", c."status" INTO cmd_project, cmd_status FROM "FinancialCommand" c WHERE c."idempotencyKey" = NEW."commandKey";
  IF cmd_project IS NULL OR cmd_project <> NEW."projectId" THEN
    RAISE EXCEPTION 'FIN_B1_CROSS_PROJECT: CostRecognition command project mismatch' USING ERRCODE = '23514';
  END IF;
  IF cmd_status <> 'IN_PROGRESS' THEN
    RAISE EXCEPTION 'FIN_B1_COMMAND_NOT_OPEN: ledger rows require an open command' USING ERRCODE = '23514';
  END IF;
  IF NEW."entryType" = 'REVERSAL' THEN
    SELECT c."entryType", c."projectId", c."costEventId", c."allocationId", c."costClass", c."location",
           c."revenueRecognitionId", c."amountKopecks"
      INTO orig_entry, orig_project, orig_event, orig_alloc, orig_class, orig_location, orig_revenue, orig_amount
      FROM "CostRecognition" c WHERE c.id = NEW."reversalOfId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'FIN_B1_REVERSAL_MISSING: original cost recognition not found' USING ERRCODE = '23514';
    END IF;
    IF orig_entry <> 'ORIGINAL' OR orig_project <> NEW."projectId" OR orig_event <> NEW."costEventId"
       OR orig_alloc IS DISTINCT FROM NEW."allocationId" OR orig_class <> NEW."costClass" OR orig_location <> NEW."location"
       OR orig_revenue IS DISTINCT FROM NEW."revenueRecognitionId" OR NEW."amountKopecks" <> -orig_amount THEN
      RAISE EXCEPTION 'FIN_B1_REVERSAL_INVALID: cost recognition reversal must reference original same scope/exact opposite amount' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_b1_cost_recognition_validate BEFORE INSERT ON "CostRecognition"
  FOR EACH ROW EXECUTE FUNCTION finance_b1_validate_cost_recognition();

-- S1B-COR-04: periodKey must equal businessDate month and closed periods reject inserts.
CREATE FUNCTION finance_b1_period_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_char(NEW."businessDate", 'YYYY-MM') <> NEW."periodKey" THEN
    RAISE EXCEPTION 'FIN_B1_PERIOD_KEY_MISMATCH: periodKey must equal businessDate YYYY-MM' USING ERRCODE = '23514';
  END IF;
  PERFORM assert_financial_period_open(NEW."businessDate"::timestamp);
  RETURN NEW;
END $$;
CREATE TRIGGER finance_b1_revenue_period BEFORE INSERT ON "RevenueRecognition"
  FOR EACH ROW EXECUTE FUNCTION finance_b1_period_guard();
CREATE TRIGGER finance_b1_cost_event_period BEFORE INSERT ON "CostEvent"
  FOR EACH ROW EXECUTE FUNCTION finance_b1_period_guard();
CREATE TRIGGER finance_b1_cost_recognition_period BEFORE INSERT ON "CostRecognition"
  FOR EACH ROW EXECUTE FUNCTION finance_b1_period_guard();

-- S1B-COR-07: command contract. IN_PROGRESS insert; only result/status columns update to POSTED once.
CREATE FUNCTION finance_b1_command_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'FIN_B1_COMMAND_APPEND_ONLY: FinancialCommand cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'IN_PROGRESS' OR NEW."completedAt" IS NOT NULL OR NEW."resultJson" IS NOT NULL
       OR NEW."resultKind" IS NOT NULL OR NEW."resultId" IS NOT NULL THEN
      RAISE EXCEPTION 'FIN_B1_COMMAND_INSERT_CONTRACT: command must start IN_PROGRESS without result/completedAt' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."status" = 'POSTED' THEN
    RAISE EXCEPTION 'FIN_B1_COMMAND_IMMUTABLE: POSTED command cannot be updated' USING ERRCODE = '23514';
  END IF;
  IF NEW."idempotencyKey" <> OLD."idempotencyKey" OR NEW."commandType" <> OLD."commandType"
     OR NEW."actorId" <> OLD."actorId" OR NEW."scopeKind" <> OLD."scopeKind"
     OR NEW."scopeId" IS DISTINCT FROM OLD."scopeId" OR NEW."projectId" IS DISTINCT FROM OLD."projectId"
     OR NEW."requestHash" <> OLD."requestHash" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'FIN_B1_COMMAND_IMMUTABLE: command identity/scope/request parameters cannot change' USING ERRCODE = '23514';
  END IF;
  IF NEW."status" = 'IN_PROGRESS' THEN
    IF NEW."completedAt" IS NOT NULL OR NEW."resultJson" IS NOT NULL OR NEW."resultKind" IS NOT NULL OR NEW."resultId" IS NOT NULL THEN
      RAISE EXCEPTION 'FIN_B1_COMMAND_IN_PROGRESS: unfinished command cannot have result/completedAt' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."status" = 'POSTED' THEN
    IF NEW."completedAt" IS NULL OR NEW."resultJson" IS NULL THEN
      RAISE EXCEPTION 'FIN_B1_COMMAND_POSTED: POSTED command requires completedAt and saved resultJson' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_b1_command_guard BEFORE INSERT OR UPDATE OR DELETE ON "FinancialCommand"
  FOR EACH ROW EXECUTE FUNCTION finance_b1_command_guard();

-- S1B-COR-08: deny ordinary UPDATE/DELETE/TRUNCATE on ledgers and TRUNCATE on all six tables.
CREATE FUNCTION finance_b1_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'FIN_B1_APPEND_ONLY: % operation is forbidden on %', TG_OP, TG_TABLE_NAME USING ERRCODE = '23514';
END $$;
CREATE FUNCTION finance_b1_no_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'FIN_B1_TRUNCATE_FORBIDDEN: % cannot be truncated', TG_TABLE_NAME USING ERRCODE = '23514';
END $$;
CREATE TRIGGER finance_b1_revenue_append_only BEFORE UPDATE OR DELETE ON "RevenueRecognition"
  FOR EACH ROW EXECUTE FUNCTION finance_b1_append_only();
CREATE TRIGGER finance_b1_cost_event_append_only BEFORE UPDATE OR DELETE ON "CostEvent"
  FOR EACH ROW EXECUTE FUNCTION finance_b1_append_only();
CREATE TRIGGER finance_b1_cost_recognition_append_only BEFORE UPDATE OR DELETE ON "CostRecognition"
  FOR EACH ROW EXECUTE FUNCTION finance_b1_append_only();
CREATE TRIGGER finance_b1_obligation_no_truncate BEFORE TRUNCATE ON "ContractObligation"
  FOR EACH STATEMENT EXECUTE FUNCTION finance_b1_no_truncate();
CREATE TRIGGER finance_b1_allocation_no_truncate BEFORE TRUNCATE ON "AcceptanceAllocation"
  FOR EACH STATEMENT EXECUTE FUNCTION finance_b1_no_truncate();
CREATE TRIGGER finance_b1_revenue_no_truncate BEFORE TRUNCATE ON "RevenueRecognition"
  FOR EACH STATEMENT EXECUTE FUNCTION finance_b1_no_truncate();
CREATE TRIGGER finance_b1_cost_event_no_truncate BEFORE TRUNCATE ON "CostEvent"
  FOR EACH STATEMENT EXECUTE FUNCTION finance_b1_no_truncate();
CREATE TRIGGER finance_b1_cost_recognition_no_truncate BEFORE TRUNCATE ON "CostRecognition"
  FOR EACH STATEMENT EXECUTE FUNCTION finance_b1_no_truncate();
CREATE TRIGGER finance_b1_command_no_truncate BEFORE TRUNCATE ON "FinancialCommand"
  FOR EACH STATEMENT EXECUTE FUNCTION finance_b1_no_truncate();

-- Dedicated NOLOGIN runtime role for future finance service activation.
-- S1-B1 does not switch the application DATABASE_URL; activation is HOLD.
-- The migration owner remains able to run DDL/migrations; ordinary app runtime must use this role.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_finance_runtime') THEN
    CREATE ROLE crm_finance_runtime NOLOGIN;
  END IF;
END $$;
REVOKE ALL ON TABLE "ContractObligation","AcceptanceAllocation","RevenueRecognition","CostEvent","CostRecognition","FinancialCommand" FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO crm_finance_runtime;
GRANT SELECT ON TABLE "Project","Contract","AcceptanceAct","PeriodClose","User" TO crm_finance_runtime;
GRANT SELECT, INSERT ON TABLE "ContractObligation","AcceptanceAllocation","RevenueRecognition","CostEvent","CostRecognition","FinancialCommand" TO crm_finance_runtime;
GRANT UPDATE ("status","resultKind","resultId","resultJson","updatedAt","completedAt") ON TABLE "FinancialCommand" TO crm_finance_runtime;
GRANT USAGE ON TYPE "FinanceEntryType","FinanceCostClass","FinanceCostSourceType","FinanceCostLocation","FinanceCommandStatus" TO crm_finance_runtime;


-- Vera B1 hardening: a cost posting is not a reversal merely because it
-- transfers value out of WIP. Negative originals are restricted to WIP
-- release linked to revenue; COGS originals and WIP accruals are positive.
ALTER TABLE "CostRecognition" ADD CONSTRAINT "fin_b1_cost_recognition_original_direction"
  CHECK ("entryType" <> 'ORIGINAL' OR "amountKopecks" > 0
    OR ("location" = 'WIP' AND "revenueRecognitionId" IS NOT NULL));

-- Allocations are financial source identities, not mutable draft documents.
-- Corrections require a new approved operation; never rewrite posted scope.
CREATE TRIGGER finance_b1_allocation_immutable BEFORE UPDATE OR DELETE ON "AcceptanceAllocation"
  FOR EACH ROW EXECUTE FUNCTION finance_b1_append_only();

-- Keep the obligation identity stable once created. Status can change;
-- amount corrections require a separately designed adjustment workflow.
CREATE FUNCTION finance_b1_obligation_identity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW."projectId" IS DISTINCT FROM OLD."projectId"
     OR NEW."contractId" IS DISTINCT FROM OLD."contractId"
     OR NEW.code IS DISTINCT FROM OLD.code
     OR NEW."amountKopecks" IS DISTINCT FROM OLD."amountKopecks"
     OR NEW.currency IS DISTINCT FROM OLD.currency THEN
    RAISE EXCEPTION 'FIN_B1_OBLIGATION_IMMUTABLE: obligation identity and amount cannot be rewritten' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_b1_obligation_identity BEFORE UPDATE ON "ContractObligation"
  FOR EACH ROW EXECUTE FUNCTION finance_b1_obligation_identity_guard();


-- Serialize allocation capacity checks at the obligation root. A no-op
-- UPDATE creates a row version, so repeatable-read competitors must retry
-- rather than validate against a stale snapshot.
CREATE OR REPLACE FUNCTION finance_b1_validate_allocation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE act_project text; obligation_project text; obligation_amount bigint; used numeric;
BEGIN
  SELECT a."projectId" INTO act_project FROM "AcceptanceAct" a WHERE a.id = NEW."acceptanceActId";
  UPDATE "ContractObligation" SET "updatedAt" = "updatedAt"
    WHERE id = NEW."obligationId"
    RETURNING "projectId", "amountKopecks" INTO obligation_project, obligation_amount;
  IF act_project IS NULL OR obligation_project IS NULL OR act_project <> obligation_project THEN
    RAISE EXCEPTION 'FIN_B1_CROSS_PROJECT: AcceptanceAllocation act/obligation project mismatch' USING ERRCODE = '23514';
  END IF;
  SELECT COALESCE(SUM(a."amountKopecks"),0) INTO used FROM "AcceptanceAllocation" a
    WHERE a."obligationId" = NEW."obligationId";
  IF used + NEW."amountKopecks" > obligation_amount THEN
    RAISE EXCEPTION 'FIN_B1_ALLOCATION_EXCEEDS_OBLIGATION' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
-- The restricted role needs only this column for the serialization write.
GRANT UPDATE ("updatedAt") ON TABLE "ContractObligation" TO crm_finance_runtime;

-- A command claim is transient within a transaction, never a durable
-- unfinished command. Check current row state at deferred trigger time.
CREATE FUNCTION finance_b1_command_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "FinancialCommand" c
    WHERE c."idempotencyKey" = NEW."idempotencyKey" AND c.status = 'POSTED'
  ) THEN
    RAISE EXCEPTION 'FIN_B1_COMMAND_UNFINISHED: command must be posted before commit' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER finance_b1_command_commit_guard
  AFTER INSERT OR UPDATE ON "FinancialCommand"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION finance_b1_command_commit_guard();
