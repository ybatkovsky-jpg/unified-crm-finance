DROP INDEX "Production_projectId_key";
ALTER TABLE "Production" ADD COLUMN "title" TEXT, ADD COLUMN "materialsReceivedAt" TIMESTAMP(3);
