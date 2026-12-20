CREATE TABLE "OrgProjectDependency" (
  "predecessorId" TEXT NOT NULL,
  "successorId" TEXT NOT NULL,
  CONSTRAINT "OrgProjectDependency_pkey" PRIMARY KEY ("predecessorId", "successorId"),
  CONSTRAINT "OrgProjectDependency_no_self" CHECK ("predecessorId" <> "successorId")
);
CREATE INDEX "OrgProjectDependency_successorId_idx" ON "OrgProjectDependency"("successorId");
ALTER TABLE "OrgProjectDependency" ADD CONSTRAINT "OrgProjectDependency_predecessorId_fkey" FOREIGN KEY ("predecessorId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrgProjectDependency" ADD CONSTRAINT "OrgProjectDependency_successorId_fkey" FOREIGN KEY ("successorId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;
