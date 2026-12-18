-- CreateTable
CREATE TABLE "DealAttachment" (
    "id" TEXT NOT NULL,
    "dealId" TEXT NOT NULL,
    "fileId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'other',
    "name" TEXT NOT NULL,
    "uploadedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DealAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DealAttachment_dealId_idx" ON "DealAttachment"("dealId");

-- CreateIndex
CREATE INDEX "DealAttachment_kind_idx" ON "DealAttachment"("kind");

-- CreateIndex
CREATE INDEX "DealAttachment_fileId_idx" ON "DealAttachment"("fileId");

-- CreateIndex
CREATE INDEX "DealAttachment_uploadedBy_idx" ON "DealAttachment"("uploadedBy");

-- AddForeignKey
ALTER TABLE "DealAttachment" ADD CONSTRAINT "DealAttachment_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "Deal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DealAttachment" ADD CONSTRAINT "DealAttachment_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "FileEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DealAttachment" ADD CONSTRAINT "DealAttachment_uploadedBy_fkey" FOREIGN KEY ("uploadedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill: старые одиночные чертежи и акты сделки становятся обычными вложениями.
INSERT INTO "DealAttachment" ("id", "dealId", "fileId", "kind", "name", "uploadedBy", "createdAt", "updatedAt")
SELECT 'legacy-drawing-' || d."id", d."id", d."drawingFileId", 'drawing', f."fileName", f."uploadedBy", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Deal" d
JOIN "FileEntity" f ON f."id" = d."drawingFileId"
WHERE d."drawingFileId" IS NOT NULL;

INSERT INTO "DealAttachment" ("id", "dealId", "fileId", "kind", "name", "uploadedBy", "createdAt", "updatedAt")
SELECT 'legacy-act-' || d."id", d."id", d."actFileId", 'act', f."fileName", f."uploadedBy", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Deal" d
JOIN "FileEntity" f ON f."id" = d."actFileId"
WHERE d."actFileId" IS NOT NULL;

-- DropForeignKey
ALTER TABLE "Deal" DROP CONSTRAINT "Deal_actFileId_fkey";

-- DropForeignKey
ALTER TABLE "Deal" DROP CONSTRAINT "Deal_drawingFileId_fkey";

-- AlterTable
ALTER TABLE "Deal" DROP COLUMN "actFileId",
DROP COLUMN "drawingFileId";
