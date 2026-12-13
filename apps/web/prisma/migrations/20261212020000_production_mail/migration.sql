ALTER TABLE "Production" ADD COLUMN "partnerConfirmedAt" TIMESTAMP(3);

CREATE TABLE "ProductionMail" (
  "id" TEXT PRIMARY KEY,
  "productionId" TEXT REFERENCES "Production"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "direction" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "messageId" TEXT,
  "mailbox" TEXT,
  "uid" INTEGER,
  "addressFrom" TEXT NOT NULL,
  "addressTo" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "warning" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "ProductionMail_mailbox_uid_key" ON "ProductionMail"("mailbox", "uid");
CREATE INDEX "ProductionMail_messageId_idx" ON "ProductionMail"("messageId");
CREATE INDEX "ProductionMail_productionId_createdAt_idx" ON "ProductionMail"("productionId", "createdAt");

CREATE TABLE "ProductionMailAttachment" (
  "id" TEXT PRIMARY KEY,
  "mailId" TEXT NOT NULL REFERENCES "ProductionMail"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "name" TEXT NOT NULL,
  "content" BYTEA NOT NULL,
  "size" INTEGER NOT NULL
);
CREATE INDEX "ProductionMailAttachment_mailId_idx" ON "ProductionMailAttachment"("mailId");
