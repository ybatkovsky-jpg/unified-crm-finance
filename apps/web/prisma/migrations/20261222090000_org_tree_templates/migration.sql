-- AlterTable
ALTER TABLE "Department" ADD COLUMN     "parentId" TEXT;

-- AlterTable
ALTER TABLE "OrgFunction" ADD COLUMN     "parentId" TEXT;

-- CreateTable
CREATE TABLE "OrgProjectTemplate" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "definition" JSONB NOT NULL,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "OrgProjectTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Department_parentId_idx" ON "Department"("parentId");

-- CreateIndex
CREATE INDEX "OrgFunction_parentId_idx" ON "OrgFunction"("parentId");

-- AddForeignKey
ALTER TABLE "Department" ADD CONSTRAINT "Department_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrgFunction" ADD CONSTRAINT "OrgFunction_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "OrgFunction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
