ALTER TABLE "EmailLog" ADD COLUMN "purchaseRequestId" TEXT;
CREATE INDEX "EmailLog_purchaseRequestId_idx" ON "EmailLog"("purchaseRequestId");
