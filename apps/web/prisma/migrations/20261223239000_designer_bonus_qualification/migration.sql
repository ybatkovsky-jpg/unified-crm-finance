-- Vera FIN-A-FINAL: immutable evidence of when the bonus earning right first arose.
CREATE TABLE "DesignerBonusQualification" (
  "id" TEXT NOT NULL,
  "bonusId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "qualifiedAt" TIMESTAMPTZ(6) NOT NULL,
  "businessDate" DATE NOT NULL,
  "periodKey" CHAR(7) NOT NULL,
  "amountKopecks" BIGINT NOT NULL,
  "performerId" TEXT,
  "contractKopecks" BIGINT NOT NULL,
  "confirmedPaymentKopecks" BIGINT NOT NULL,
  "proof" JSONB NOT NULL,
  "actorId" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DesignerBonusQualification_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DesignerBonusQualification_amount_positive" CHECK ("amountKopecks" > 0),
  CONSTRAINT "DesignerBonusQualification_contract_nonnegative" CHECK ("contractKopecks" >= 0),
  CONSTRAINT "DesignerBonusQualification_payment_nonnegative" CHECK ("confirmedPaymentKopecks" >= 0),
  CONSTRAINT "DesignerBonusQualification_period_key" CHECK ("periodKey" = to_char("businessDate", 'YYYY-MM'))
);
CREATE UNIQUE INDEX "DesignerBonusQualification_bonusId_key" ON "DesignerBonusQualification"("bonusId");
CREATE INDEX "DesignerBonusQualification_projectId_qualifiedAt_idx" ON "DesignerBonusQualification"("projectId", "qualifiedAt");
ALTER TABLE "DesignerBonusQualification" ADD CONSTRAINT "DesignerBonusQualification_bonusId_fkey"
  FOREIGN KEY ("bonusId") REFERENCES "DesignerBonus"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE FUNCTION finance_designer_bonus_qualification_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'FIN_BONUS_QUALIFICATION_IMMUTABLE: qualification evidence cannot be changed' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER finance_designer_bonus_qualification_append_only
  BEFORE UPDATE OR DELETE ON "DesignerBonusQualification"
  FOR EACH ROW EXECUTE FUNCTION finance_designer_bonus_qualification_immutable();
