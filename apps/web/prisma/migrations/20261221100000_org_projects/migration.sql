-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "orgRequired" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "orgStageId" TEXT;

-- CreateTable
CREATE TABLE "OrgProject" (
    "id" TEXT NOT NULL,
    "number" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "deadline" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "OrgProject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrgProjectMember" (
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL,

    CONSTRAINT "OrgProjectMember_pkey" PRIMARY KEY ("projectId","userId")
);

-- CreateTable
CREATE TABLE "OrgProjectStage" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "OrgProjectStage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OrgProject_number_key" ON "OrgProject"("number");

-- CreateIndex
CREATE INDEX "OrgProject_deletedAt_deadline_idx" ON "OrgProject"("deletedAt", "deadline");

-- CreateIndex
CREATE INDEX "OrgProjectMember_userId_idx" ON "OrgProjectMember"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "OrgProjectStage_projectId_position_key" ON "OrgProjectStage"("projectId", "position");

-- CreateIndex
CREATE INDEX "Task_orgStageId_idx" ON "Task"("orgStageId");

-- AddForeignKey
ALTER TABLE "OrgProject" ADD CONSTRAINT "OrgProject_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrgProjectMember" ADD CONSTRAINT "OrgProjectMember_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "OrgProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrgProjectMember" ADD CONSTRAINT "OrgProjectMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrgProjectStage" ADD CONSTRAINT "OrgProjectStage_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "OrgProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_orgStageId_fkey" FOREIGN KEY ("orgStageId") REFERENCES "OrgProjectStage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "OrgProjectMember_lead" ON "OrgProjectMember" ("projectId") WHERE "role" = 'lead';
ALTER TABLE "Task" ADD CONSTRAINT "Task_org_only" CHECK ("orgStageId" IS NULL OR ("type" = 'org' AND "projectId" IS NULL AND "dealId" IS NULL AND "contactId" IS NULL));
