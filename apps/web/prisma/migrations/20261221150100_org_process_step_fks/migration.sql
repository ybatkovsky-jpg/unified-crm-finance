ALTER TABLE "OrgProcessStep" ADD CONSTRAINT "OrgProcessStep_functionId_fkey" FOREIGN KEY ("functionId") REFERENCES "OrgFunction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrgProcessStep" ADD CONSTRAINT "OrgProcessStep_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrgProcessStep" ADD CONSTRAINT "OrgProcessStep_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "OrgProcessStep_functionId_idx" ON "OrgProcessStep"("functionId");
ALTER TABLE "OrgProcessStep" ADD CONSTRAINT "OrgProcessStep_distinct_reviewer" CHECK ("assigneeId" <> "reviewerId");
