ALTER TABLE "OrgProcessGraphRun" ADD COLUMN "journal" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "OrgProcessGraphRun" ADD CONSTRAINT "OrgProcessGraphRun_startedBy_fkey" FOREIGN KEY ("startedBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "OrgProcessGraphRun_startedBy_idx" ON "OrgProcessGraphRun"("startedBy");
ALTER TABLE "OrgProcessGraphWork" DROP CONSTRAINT "OrgProcessGraphWork_assigneeId_fkey", DROP CONSTRAINT "OrgProcessGraphWork_reviewerId_fkey";
ALTER TABLE "OrgProcessGraphWork" ADD CONSTRAINT "OrgProcessGraphWork_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE, ADD CONSTRAINT "OrgProcessGraphWork_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
