ALTER TABLE "LearningProgram" ADD COLUMN "retiredAt" TIMESTAMP(3), ADD COLUMN "retiredReason" TEXT;
ALTER TABLE "LearningAssignment" ADD COLUMN "retirementAcknowledgedAt" TIMESTAMP(3);
