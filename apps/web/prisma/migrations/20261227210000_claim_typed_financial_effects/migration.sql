-- FIN-D.2B typed ledger schema; posting deliberately unavailable until D.3.
BEGIN;
-- CreateEnum
CREATE TYPE "ClaimFinancialEffectKind" AS ENUM ('ADDITIONAL_COST', 'REVENUE_CORRECTION', 'COST_CORRECTION', 'CLIENT_REFUND', 'SUPPLIER_REFUND', 'STOCK_RETURN', 'WIP_OUTFLOW');


-- AlterTable
ALTER TABLE "RevenueRecognition" ADD COLUMN     "claimSettlementLineId" TEXT,
ADD COLUMN     "correctionOfId" TEXT;

-- AlterTable
ALTER TABLE "CostRecognition" ADD COLUMN     "claimSettlementLineId" TEXT,
ADD COLUMN     "compensationCashDocumentId" TEXT,
ADD COLUMN     "correctionOfId" TEXT;

-- CreateTable
CREATE TABLE "ClaimFinancialEffect" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "claimLineId" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "settlementLineId" TEXT NOT NULL,
    "kind" "ClaimFinancialEffectKind" NOT NULL,
    "amountKopecks" BIGINT NOT NULL,
    "commandKey" TEXT NOT NULL,
    "businessDate" DATE NOT NULL,
    "periodKey" CHAR(7) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revenueRecognitionId" TEXT,
    "costRecognitionId" TEXT,
    "costEventId" TEXT,
    "financeCashDocumentId" TEXT,
    "financeCreditMovementId" TEXT,
    "projectPaymentRefundId" TEXT,
    "inventoryValuationLedgerId" TEXT,
    "workshopWipMovementId" TEXT,

    CONSTRAINT "ClaimFinancialEffect_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClaimFinancialEffect_revenueRecognitionId_key" ON "ClaimFinancialEffect"("revenueRecognitionId");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimFinancialEffect_costRecognitionId_key" ON "ClaimFinancialEffect"("costRecognitionId");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimFinancialEffect_costEventId_key" ON "ClaimFinancialEffect"("costEventId");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimFinancialEffect_financeCashDocumentId_key" ON "ClaimFinancialEffect"("financeCashDocumentId");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimFinancialEffect_financeCreditMovementId_key" ON "ClaimFinancialEffect"("financeCreditMovementId");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimFinancialEffect_projectPaymentRefundId_key" ON "ClaimFinancialEffect"("projectPaymentRefundId");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimFinancialEffect_inventoryValuationLedgerId_key" ON "ClaimFinancialEffect"("inventoryValuationLedgerId");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimFinancialEffect_workshopWipMovementId_key" ON "ClaimFinancialEffect"("workshopWipMovementId");

-- CreateIndex
CREATE INDEX "ClaimFinancialEffect_claimId_settlementId_idx" ON "ClaimFinancialEffect"("claimId", "settlementId");

-- CreateIndex
CREATE INDEX "ClaimFinancialEffect_settlementLineId_idx" ON "ClaimFinancialEffect"("settlementLineId");

-- CreateIndex
CREATE INDEX "ClaimFinancialEffect_commandKey_idx" ON "ClaimFinancialEffect"("commandKey");

-- CreateIndex
CREATE INDEX "RevenueRecognition_correctionOfId_idx" ON "RevenueRecognition"("correctionOfId");

-- CreateIndex
CREATE UNIQUE INDEX "RevenueRecognition_claimSettlementLineId_correctionOfId_key" ON "RevenueRecognition"("claimSettlementLineId", "correctionOfId");

-- CreateIndex
CREATE INDEX "CostRecognition_correctionOfId_idx" ON "CostRecognition"("correctionOfId");

-- CreateIndex
CREATE INDEX "CostRecognition_compensationCashDocumentId_idx" ON "CostRecognition"("compensationCashDocumentId");

-- CreateIndex
CREATE UNIQUE INDEX "CostRecognition_claimSettlementLineId_correctionOfId_key" ON "CostRecognition"("claimSettlementLineId", "correctionOfId");

-- AddForeignKey
ALTER TABLE "RevenueRecognition" ADD CONSTRAINT "RevenueRecognition_correctionOfId_fkey" FOREIGN KEY ("correctionOfId") REFERENCES "RevenueRecognition"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "RevenueRecognition" ADD CONSTRAINT "RevenueRecognition_claimSettlementLineId_fkey" FOREIGN KEY ("claimSettlementLineId") REFERENCES "ClaimSettlementLine"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CostRecognition" ADD CONSTRAINT "CostRecognition_correctionOfId_fkey" FOREIGN KEY ("correctionOfId") REFERENCES "CostRecognition"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CostRecognition" ADD CONSTRAINT "CostRecognition_claimSettlementLineId_fkey" FOREIGN KEY ("claimSettlementLineId") REFERENCES "ClaimSettlementLine"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CostRecognition" ADD CONSTRAINT "CostRecognition_compensationCashDocumentId_fkey" FOREIGN KEY ("compensationCashDocumentId") REFERENCES "FinanceCashDocument"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClaimFinancialEffect" ADD CONSTRAINT "ClaimFinancialEffect_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "ClaimCase"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClaimFinancialEffect" ADD CONSTRAINT "ClaimFinancialEffect_claimLineId_fkey" FOREIGN KEY ("claimLineId") REFERENCES "ClaimLine"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClaimFinancialEffect" ADD CONSTRAINT "ClaimFinancialEffect_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "ClaimSettlement"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClaimFinancialEffect" ADD CONSTRAINT "ClaimFinancialEffect_settlementLineId_fkey" FOREIGN KEY ("settlementLineId") REFERENCES "ClaimSettlementLine"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClaimFinancialEffect" ADD CONSTRAINT "ClaimFinancialEffect_revenueRecognitionId_fkey" FOREIGN KEY ("revenueRecognitionId") REFERENCES "RevenueRecognition"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClaimFinancialEffect" ADD CONSTRAINT "ClaimFinancialEffect_costRecognitionId_fkey" FOREIGN KEY ("costRecognitionId") REFERENCES "CostRecognition"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClaimFinancialEffect" ADD CONSTRAINT "ClaimFinancialEffect_costEventId_fkey" FOREIGN KEY ("costEventId") REFERENCES "CostEvent"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClaimFinancialEffect" ADD CONSTRAINT "ClaimFinancialEffect_financeCashDocumentId_fkey" FOREIGN KEY ("financeCashDocumentId") REFERENCES "FinanceCashDocument"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClaimFinancialEffect" ADD CONSTRAINT "ClaimFinancialEffect_financeCreditMovementId_fkey" FOREIGN KEY ("financeCreditMovementId") REFERENCES "FinanceCreditMovement"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClaimFinancialEffect" ADD CONSTRAINT "ClaimFinancialEffect_projectPaymentRefundId_fkey" FOREIGN KEY ("projectPaymentRefundId") REFERENCES "ProjectPaymentRefund"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClaimFinancialEffect" ADD CONSTRAINT "ClaimFinancialEffect_inventoryValuationLedgerId_fkey" FOREIGN KEY ("inventoryValuationLedgerId") REFERENCES "InventoryValuationLedger"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClaimFinancialEffect" ADD CONSTRAINT "ClaimFinancialEffect_workshopWipMovementId_fkey" FOREIGN KEY ("workshopWipMovementId") REFERENCES "WorkshopWipMovement"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ClaimFinancialEffect" ADD CONSTRAINT "ClaimFinancialEffect_commandKey_fkey" FOREIGN KEY ("commandKey") REFERENCES "FinancialCommand"("idempotencyKey") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE public."RevenueRecognition" DROP CONSTRAINT "fin_b1_revenue_signed_shape",
  ADD CONSTRAINT "fin_b1_revenue_signed_shape" CHECK (
    ("entryType"='ORIGINAL' AND "amountKopecks">0 AND "reversalOfId" IS NULL AND "correctionOfId" IS NULL AND "claimSettlementLineId" IS NULL)
    OR ("entryType"='REVERSAL' AND "amountKopecks"<0 AND "reversalOfId" IS NOT NULL AND "correctionOfId" IS NULL AND "claimSettlementLineId" IS NULL)
    OR ("entryType"='CORRECTION' AND "amountKopecks"<0 AND "reversalOfId" IS NULL AND "correctionOfId" IS NOT NULL AND "claimSettlementLineId" IS NOT NULL));
ALTER TABLE public."CostRecognition" DROP CONSTRAINT "fin_b1_cost_recognition_signed_shape",
  ADD CONSTRAINT "fin_b1_cost_recognition_signed_shape" CHECK (
    ("entryType"='ORIGINAL' AND "amountKopecks"<>0 AND "reversalOfId" IS NULL AND "correctionOfId" IS NULL AND "claimSettlementLineId" IS NULL AND "compensationCashDocumentId" IS NULL)
    OR ("entryType"='REVERSAL' AND "amountKopecks"<>0 AND "reversalOfId" IS NOT NULL AND "correctionOfId" IS NULL AND "claimSettlementLineId" IS NULL AND "compensationCashDocumentId" IS NULL)
    OR ("entryType"='CORRECTION' AND "amountKopecks"<0 AND "reversalOfId" IS NULL AND "correctionOfId" IS NOT NULL AND "claimSettlementLineId" IS NOT NULL AND "compensationCashDocumentId" IS NOT NULL));

ALTER TABLE public."ClaimFinancialEffect" ADD CONSTRAINT "ClaimFinancialEffect_amount_positive" CHECK ("amountKopecks">0),
  ADD CONSTRAINT "ClaimFinancialEffect_one_target" CHECK (num_nonnulls("revenueRecognitionId","costRecognitionId","costEventId","financeCashDocumentId","financeCreditMovementId","projectPaymentRefundId","inventoryValuationLedgerId","workshopWipMovementId")=1),
  ADD CONSTRAINT "ClaimFinancialEffect_kind_target" CHECK (
    (kind='REVENUE_CORRECTION' AND "revenueRecognitionId" IS NOT NULL)
    OR (kind='COST_CORRECTION' AND "costRecognitionId" IS NOT NULL)
    OR (kind='ADDITIONAL_COST' AND num_nonnulls("costEventId","costRecognitionId")=1)
    OR (kind='CLIENT_REFUND' AND num_nonnulls("financeCashDocumentId","financeCreditMovementId","projectPaymentRefundId")=1)
    OR (kind='SUPPLIER_REFUND' AND num_nonnulls("financeCashDocumentId","financeCreditMovementId")=1)
    OR (kind IN ('STOCK_RETURN','WIP_OUTFLOW') AND num_nonnulls("inventoryValuationLedgerId","workshopWipMovementId")=1)),
  ADD CONSTRAINT "ClaimFinancialEffect_period" CHECK ("periodKey"=to_char("businessDate",'YYYY-MM'));

-- Shared locking with existing full reversals; original rows stay immutable.
CREATE FUNCTION public.crm_claim_revenue_correction_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE o public."RevenueRecognition"%ROWTYPE; used numeric;
BEGIN
  IF NEW."entryType" NOT IN ('REVERSAL','CORRECTION') THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('crm-user-administration'));
  PERFORM public.financial_period_lock();
  SELECT * INTO o FROM public."RevenueRecognition" WHERE id=coalesce(NEW."correctionOfId",NEW."reversalOfId") FOR UPDATE;
  IF NOT FOUND THEN
    IF NEW."entryType"='REVERSAL' THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'CLAIM_CORRECTION_ORIGINAL_REQUIRED' USING ERRCODE='23514';
  END IF;
  SELECT coalesce(sum(-"amountKopecks"::numeric),0) INTO used FROM public."RevenueRecognition" WHERE "correctionOfId"=o.id;
  IF NEW."entryType"='REVERSAL' THEN
    IF used>0 THEN RAISE EXCEPTION 'ORIGINAL_PARTIALLY_CORRECTED' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF o."entryType"<>'ORIGINAL' OR o."amountKopecks"<=0 OR NEW."amountKopecks">=0
    OR ROW(o."projectId",o."acceptanceActId",o."allocationId",o."recognitionGeneration") IS DISTINCT FROM ROW(NEW."projectId",NEW."acceptanceActId",NEW."allocationId",NEW."recognitionGeneration")
    OR EXISTS(SELECT 1 FROM public."RevenueRecognition" WHERE "reversalOfId"=o.id) OR used-NEW."amountKopecks"::numeric>o."amountKopecks"
    THEN RAISE EXCEPTION 'CLAIM_CORRECTION_LIMIT_OR_SCOPE' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public."ClaimSettlementLine" l JOIN public."ClaimSettlement" s ON s.id=l."settlementId" JOIN public."ClaimCase" c ON c.id=s."claimId"
    WHERE l.id=NEW."claimSettlementLineId" AND l."lineKind"='REVENUE_CORRECTION' AND l.binding->>'originalRevenueRecognitionId'=o.id
      AND l."amountKopecks"=-NEW."amountKopecks"::numeric AND s.status='APPROVED' AND c."projectId"=o."projectId") THEN
    RAISE EXCEPTION 'CLAIM_CORRECTION_BINDING_INVALID' USING ERRCODE='23514'; END IF;
  RAISE EXCEPTION 'CLAIM_FINANCIAL_EXECUTION_NOT_ENABLED' USING ERRCODE='23514';
END $$;

CREATE FUNCTION public.crm_claim_cost_correction_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE o public."CostRecognition"%ROWTYPE; compensation public."FinanceCashDocument"%ROWTYPE; used numeric; net numeric;
BEGIN
  IF NEW."entryType" NOT IN ('REVERSAL','CORRECTION') THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('crm-user-administration'));
  PERFORM public.financial_period_lock();
  SELECT * INTO o FROM public."CostRecognition" WHERE id=coalesce(NEW."correctionOfId",NEW."reversalOfId");
  IF NOT FOUND THEN
    IF NEW."entryType"='REVERSAL' THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'CLAIM_CORRECTION_ORIGINAL_REQUIRED' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM public."CostEvent" WHERE id=o."costEventId" FOR UPDATE;
  SELECT * INTO o FROM public."CostRecognition" WHERE id=coalesce(NEW."correctionOfId",NEW."reversalOfId") FOR UPDATE;
  IF NOT FOUND THEN
    IF NEW."entryType"='REVERSAL' THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'CLAIM_CORRECTION_ORIGINAL_REQUIRED' USING ERRCODE='23514';
  END IF;
  SELECT coalesce(sum(-"amountKopecks"::numeric),0) INTO used FROM public."CostRecognition" WHERE "correctionOfId"=o.id;
  IF NEW."entryType"='REVERSAL' THEN
    IF used>0 THEN RAISE EXCEPTION 'ORIGINAL_PARTIALLY_CORRECTED' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF o."entryType"<>'ORIGINAL' OR o."amountKopecks"<=0 OR NEW."amountKopecks">=0
    OR ROW(o."projectId",o."costEventId",o."allocationId",o."costClass",o.location,o."revenueRecognitionId") IS DISTINCT FROM ROW(NEW."projectId",NEW."costEventId",NEW."allocationId",NEW."costClass",NEW.location,NEW."revenueRecognitionId")
    OR EXISTS(SELECT 1 FROM public."CostRecognition" WHERE "reversalOfId"=o.id) OR used-NEW."amountKopecks"::numeric>o."amountKopecks"
    THEN RAISE EXCEPTION 'CLAIM_CORRECTION_LIMIT_OR_SCOPE' USING ERRCODE='23514'; END IF;
  SELECT coalesce(sum("amountKopecks"::numeric),0) INTO net FROM public."CostRecognition" WHERE "costEventId"=o."costEventId" AND location=o.location;
  IF net+NEW."amountKopecks"<0 THEN RAISE EXCEPTION 'CLAIM_CORRECTION_RESIDUAL_EXCEEDED' USING ERRCODE='23514'; END IF;
  SELECT * INTO compensation FROM public."FinanceCashDocument" WHERE id=NEW."compensationCashDocumentId" FOR UPDATE;
  IF NOT FOUND OR compensation.kind<>'SUPPLIER_REFUND' OR compensation."projectId"<>o."projectId" THEN
    RAISE EXCEPTION 'CLAIM_CORRECTION_COMPENSATION_INVALID' USING ERRCODE='23514'; END IF;
  SELECT coalesce(sum(-"amountKopecks"::numeric),0) INTO used FROM public."CostRecognition" WHERE "compensationCashDocumentId"=compensation.id;
  IF used-NEW."amountKopecks"::numeric>compensation."amountKopecks" THEN RAISE EXCEPTION 'CLAIM_CORRECTION_COMPENSATION_EXCEEDED' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public."ClaimSettlementLine" l JOIN public."ClaimSettlement" s ON s.id=l."settlementId" JOIN public."ClaimCase" c ON c.id=s."claimId"
    WHERE l.id=NEW."claimSettlementLineId" AND l."lineKind"='COST_CORRECTION' AND l.binding->>'originalCostRecognitionId'=o.id
      AND l."amountKopecks"=-NEW."amountKopecks"::numeric AND s.status='APPROVED' AND c."projectId"=o."projectId"
      AND (l.binding->>'compensationCashDocumentId'=compensation.id OR l.binding ? 'compensationClaimLineId')) THEN RAISE EXCEPTION 'CLAIM_CORRECTION_BINDING_INVALID' USING ERRCODE='23514'; END IF;
  RAISE EXCEPTION 'CLAIM_FINANCIAL_EXECUTION_NOT_ENABLED' USING ERRCODE='23514';
END $$;

CREATE FUNCTION public.crm_claim_cost_event_reversal_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NEW."entryType"='ORIGINAL' AND (NEW."sourceType"='CLAIM_COST' OR NEW."costClass" IN ('CLAIM_MATERIAL','CLAIM_WORK','WARRANTY')) THEN
    RAISE EXCEPTION 'CLAIM_FINANCIAL_EXECUTION_NOT_ENABLED' USING ERRCODE='23514';
  END IF;
  IF NEW."entryType"='REVERSAL' THEN
    PERFORM pg_advisory_xact_lock(hashtext('crm-user-administration'));
    PERFORM public.financial_period_lock();
    PERFORM 1 FROM public."CostEvent" WHERE id=NEW."reversalOfId" FOR UPDATE;
    IF EXISTS(SELECT 1 FROM public."CostRecognition" WHERE "costEventId"=NEW."reversalOfId" AND "entryType"='CORRECTION') THEN
      RAISE EXCEPTION 'ORIGINAL_PARTIALLY_CORRECTED' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.crm_claim_financial_effect_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public."ClaimSettlementLine" l JOIN public."ClaimSettlement" s ON s.id=l."settlementId" JOIN public."ClaimLine" cl ON cl.id=l."claimLineId" JOIN public."ClaimCase" c ON c.id=cl."claimId"
    JOIN public."FinancialCommand" cmd ON cmd."idempotencyKey"=NEW."commandKey" AND cmd."projectId"=c."projectId"
    WHERE l.id=NEW."settlementLineId" AND s.id=NEW."settlementId" AND cl.id=NEW."claimLineId" AND c.id=NEW."claimId" AND s."claimId"=c.id AND s.status='APPROVED' AND cmd.status='IN_PROGRESS') THEN
    RAISE EXCEPTION 'CLAIM_EFFECT_SCOPE_INVALID' USING ERRCODE='23514'; END IF;
  -- D.3 must replace this fail-closed barrier with a transaction-bound posting authority and deferred command/effect reconciliation.
  RAISE EXCEPTION 'CLAIM_FINANCIAL_EXECUTION_NOT_ENABLED' USING ERRCODE='23514';
END $$;

CREATE TRIGGER claim_revenue_correction_guard BEFORE INSERT ON public."RevenueRecognition" FOR EACH ROW EXECUTE FUNCTION public.crm_claim_revenue_correction_guard();
CREATE TRIGGER claim_cost_correction_guard BEFORE INSERT ON public."CostRecognition" FOR EACH ROW EXECUTE FUNCTION public.crm_claim_cost_correction_guard();
CREATE TRIGGER claim_cost_event_reversal_guard BEFORE INSERT ON public."CostEvent" FOR EACH ROW EXECUTE FUNCTION public.crm_claim_cost_event_reversal_guard();
CREATE TRIGGER claim_financial_effect_guard BEFORE INSERT ON public."ClaimFinancialEffect" FOR EACH ROW EXECUTE FUNCTION public.crm_claim_financial_effect_guard();
CREATE TRIGGER claim_financial_effect_no_mutation BEFORE UPDATE OR DELETE ON public."ClaimFinancialEffect" FOR EACH ROW EXECUTE FUNCTION public.crm_claim_mutation_blocked();
CREATE TRIGGER claim_financial_effect_no_truncate BEFORE TRUNCATE ON public."ClaimFinancialEffect" FOR EACH STATEMENT EXECUTE FUNCTION public.crm_claim_mutation_blocked();
CREATE FUNCTION public.crm_claim_correction_proposal_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP='UPDATE' AND NEW.status<>'APPROVED' THEN RETURN NULL; END IF;
  IF EXISTS(SELECT 1 FROM public."ClaimSettlementLine" l JOIN public."RevenueRecognition" r ON r.id=l.binding->>'originalRevenueRecognitionId'
    WHERE l."settlementId"=NEW.id AND l."lineKind"='REVENUE_CORRECTION' GROUP BY r.id,r."amountKopecks"
    HAVING sum(l."amountKopecks"::numeric)>r."amountKopecks"+coalesce((SELECT sum(x."amountKopecks"::numeric) FROM public."RevenueRecognition" x WHERE x."correctionOfId"=r.id),0))
    OR EXISTS(SELECT 1 FROM public."ClaimSettlementLine" l JOIN public."CostRecognition" r ON r.id=l.binding->>'originalCostRecognitionId'
    WHERE l."settlementId"=NEW.id AND l."lineKind"='COST_CORRECTION' GROUP BY r.id,r."amountKopecks"
    HAVING sum(l."amountKopecks"::numeric)>r."amountKopecks"+coalesce((SELECT sum(x."amountKopecks"::numeric) FROM public."CostRecognition" x WHERE x."correctionOfId"=r.id),0))
    OR EXISTS(SELECT 1 FROM public."ClaimSettlementLine" l JOIN public."CostRecognition" r ON r.id=l.binding->>'originalCostRecognitionId'
    WHERE l."settlementId"=NEW.id AND l."lineKind"='COST_CORRECTION' GROUP BY r."costEventId",r.location
    HAVING sum(l."amountKopecks"::numeric)>coalesce((SELECT sum(x."amountKopecks"::numeric) FROM public."CostRecognition" x WHERE x."costEventId"=r."costEventId" AND x.location=r.location),0))
    OR EXISTS(SELECT 1 FROM public."ClaimSettlementLine" l JOIN public."FinanceCashDocument" d ON d.id=l.binding->>'compensationCashDocumentId'
    WHERE l."settlementId"=NEW.id AND l."lineKind"='COST_CORRECTION' GROUP BY d.id,d."amountKopecks"
    HAVING sum(l."amountKopecks"::numeric)>d."amountKopecks"+coalesce((SELECT sum(x."amountKopecks"::numeric) FROM public."CostRecognition" x WHERE x."compensationCashDocumentId"=d.id),0)) THEN
    RAISE EXCEPTION 'CLAIM_CORRECTION_PROPOSAL_LIMIT_EXCEEDED' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER claim_correction_proposal_guard AFTER INSERT OR UPDATE ON public."ClaimSettlement" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.crm_claim_correction_proposal_guard();
REVOKE ALL ON TABLE public."ClaimFinancialEffect" FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker,crm_trusted_session_issuer,crm_payment_receipt_guard,crm_identity_guard,crm_governance_guard,crm_governance_svc;
REVOKE ALL ON FUNCTION public.crm_claim_revenue_correction_guard(),public.crm_claim_cost_correction_guard(),public.crm_claim_cost_event_reversal_guard(),public.crm_claim_financial_effect_guard(),public.crm_claim_correction_proposal_guard() FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker,crm_trusted_session_issuer,crm_payment_receipt_guard,crm_identity_guard,crm_governance_guard,crm_governance_svc;
COMMIT;
