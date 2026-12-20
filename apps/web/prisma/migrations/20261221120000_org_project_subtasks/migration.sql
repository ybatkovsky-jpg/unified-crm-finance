CREATE TABLE "OrgProjectSubtask" (
    "parentId" TEXT NOT NULL,
    "childId" TEXT NOT NULL,
    CONSTRAINT "OrgProjectSubtask_pkey" PRIMARY KEY ("parentId", "childId")
);
CREATE INDEX "OrgProjectSubtask_childId_idx" ON "OrgProjectSubtask"("childId");
ALTER TABLE "OrgProjectSubtask" ADD CONSTRAINT "OrgProjectSubtask_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrgProjectSubtask" ADD CONSTRAINT "OrgProjectSubtask_childId_fkey" FOREIGN KEY ("childId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;
