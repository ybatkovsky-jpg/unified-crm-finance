-- FIN-D.2A: operational claims foundation only. No financial effect/settlement tables.
-- Additive after migrations 001..132; existing financial ledgers are untouched.
BEGIN;

CREATE TYPE "ClaimCaseType" AS ENUM ('WARRANTY', 'NON_WARRANTY');
CREATE TYPE "ClaimOperationStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'IN_PROGRESS', 'RESOLVED', 'CLOSED', 'CANCELLED');
CREATE TYPE "ClaimSettlementStatus" AS ENUM ('NOT_REQUIRED', 'PENDING', 'PARTIAL', 'SETTLED', 'BLOCKED');
CREATE TYPE "ClaimLineKind" AS ENUM ('ADDITIONAL_MATERIAL', 'ADDITIONAL_PRODUCTION', 'ADDITIONAL_DELIVERY', 'ADDITIONAL_INSTALLATION', 'REVENUE_CORRECTION', 'COST_CORRECTION', 'CLIENT_COMPENSATION', 'SUPPLIER_RECOVERY', 'STOCK_RETURN');
CREATE TYPE "ClaimLineStatus" AS ENUM ('DRAFT', 'APPROVED', 'EXECUTED', 'CANCELLED');
CREATE TYPE "ClaimEventType" AS ENUM ('CREATED', 'UPDATED', 'ASSIGNED', 'SUBMITTED', 'APPROVED', 'REJECTED', 'STARTED', 'RESOLVED', 'CLOSED', 'CANCELLED');

CREATE TABLE "ClaimCase" (
  "id" TEXT NOT NULL,
  "number" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "acceptanceActId" TEXT,
  "caseType" "ClaimCaseType" NOT NULL,
  "reasonCode" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "discoveredAt" DATE NOT NULL,
  "businessDate" DATE NOT NULL,
  "operationStatus" "ClaimOperationStatus" NOT NULL DEFAULT 'DRAFT',
  "settlementStatus" "ClaimSettlementStatus" NOT NULL DEFAULT 'PENDING',
  "responsibleUserId" TEXT,
  "createdBy" TEXT NOT NULL,
  "approvedBy" TEXT,
  "approvedAt" TIMESTAMP(3),
  "closedBy" TEXT,
  "closedAt" TIMESTAMP(3),
  "cancelReason" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ClaimCase_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ClaimCase_version_check" CHECK ("version" > 0),
  CONSTRAINT "ClaimCase_reason_check" CHECK (char_length(btrim("reasonCode")) > 0),
  CONSTRAINT "ClaimCase_description_check" CHECK (char_length(btrim("description")) > 0),
  CONSTRAINT "ClaimCase_closed_settlement_check" CHECK ("operationStatus" <> 'CLOSED' OR "settlementStatus" IN ('SETTLED', 'NOT_REQUIRED'))
);

CREATE UNIQUE INDEX "ClaimCase_number_key" ON "ClaimCase"("number");
CREATE INDEX "ClaimCase_projectId_operationStatus_idx" ON "ClaimCase"("projectId", "operationStatus");
CREATE INDEX "ClaimCase_responsibleUserId_idx" ON "ClaimCase"("responsibleUserId");
CREATE INDEX "ClaimCase_createdBy_idx" ON "ClaimCase"("createdBy");
CREATE INDEX "ClaimCase_discoveredAt_idx" ON "ClaimCase"("discoveredAt");
ALTER TABLE "ClaimCase" ADD CONSTRAINT "ClaimCase_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClaimCase" ADD CONSTRAINT "ClaimCase_acceptanceActId_fkey" FOREIGN KEY ("acceptanceActId") REFERENCES "AcceptanceAct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClaimCase" ADD CONSTRAINT "ClaimCase_responsibleUserId_fkey" FOREIGN KEY ("responsibleUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClaimCase" ADD CONSTRAINT "ClaimCase_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "ClaimEvent" (
  "id" TEXT NOT NULL,
  "claimId" TEXT NOT NULL,
  "eventType" "ClaimEventType" NOT NULL,
  "fromStatus" "ClaimOperationStatus",
  "toStatus" "ClaimOperationStatus",
  "actorId" TEXT NOT NULL,
  "reason" TEXT,
  "payload" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ClaimEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ClaimEvent_claimId_createdAt_idx" ON "ClaimEvent"("claimId", "createdAt");
CREATE INDEX "ClaimEvent_actorId_idx" ON "ClaimEvent"("actorId");
ALTER TABLE "ClaimEvent" ADD CONSTRAINT "ClaimEvent_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "ClaimCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClaimEvent" ADD CONSTRAINT "ClaimEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "ClaimLine" (
  "id" TEXT NOT NULL,
  "claimId" TEXT NOT NULL,
  "lineKind" "ClaimLineKind" NOT NULL,
  "amountKopecks" BIGINT NOT NULL,
  "description" TEXT NOT NULL,
  "status" "ClaimLineStatus" NOT NULL DEFAULT 'DRAFT',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ClaimLine_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ClaimLine_amount_check" CHECK ("amountKopecks" > 0),
  CONSTRAINT "ClaimLine_description_check" CHECK (char_length(btrim("description")) > 0)
);
CREATE INDEX "ClaimLine_claimId_idx" ON "ClaimLine"("claimId");
CREATE INDEX "ClaimLine_status_idx" ON "ClaimLine"("status");
ALTER TABLE "ClaimLine" ADD CONSTRAINT "ClaimLine_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "ClaimCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Operational claim history and claim records are not deletable through the app or direct SQL.
-- ClaimCase itself remains updatable only through the service's constrained transitions.
CREATE FUNCTION "crm_claim_mutation_blocked"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Claim history is append-only and claim records cannot be deleted or truncated'
    USING ERRCODE = '23514';
END $$;
CREATE TRIGGER "ClaimEvent_no_update_delete" BEFORE UPDATE OR DELETE ON "ClaimEvent" FOR EACH ROW EXECUTE FUNCTION "crm_claim_mutation_blocked"();
CREATE TRIGGER "ClaimEvent_no_truncate" BEFORE TRUNCATE ON "ClaimEvent" FOR EACH STATEMENT EXECUTE FUNCTION "crm_claim_mutation_blocked"();
CREATE TRIGGER "ClaimCase_no_delete" BEFORE DELETE ON "ClaimCase" FOR EACH ROW EXECUTE FUNCTION "crm_claim_mutation_blocked"();
CREATE TRIGGER "ClaimCase_no_truncate" BEFORE TRUNCATE ON "ClaimCase" FOR EACH STATEMENT EXECUTE FUNCTION "crm_claim_mutation_blocked"();
CREATE TRIGGER "ClaimLine_no_delete" BEFORE DELETE ON "ClaimLine" FOR EACH ROW EXECUTE FUNCTION "crm_claim_mutation_blocked"();
CREATE TRIGGER "ClaimLine_no_truncate" BEFORE TRUNCATE ON "ClaimLine" FOR EACH STATEMENT EXECUTE FUNCTION "crm_claim_mutation_blocked"();
REVOKE ALL ON FUNCTION "crm_claim_mutation_blocked"() FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker,crm_trusted_session_issuer,crm_payment_receipt_guard,crm_identity_guard,crm_governance_guard,crm_governance_svc;

COMMIT;
