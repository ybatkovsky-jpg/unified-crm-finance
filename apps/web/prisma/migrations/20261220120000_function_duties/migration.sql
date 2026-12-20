-- CreateTable
CREATE TABLE "FunctionProfile" (
    "functionId" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "duties" TEXT[],
    "programCodes" TEXT[],
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FunctionProfile_pkey" PRIMARY KEY ("functionId")
);

-- CreateTable
CREATE TABLE "FunctionCover" (
    "id" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "substituteId" TEXT NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelledAt" TIMESTAMP(3),
    "cancelledBy" TEXT,

    CONSTRAINT "FunctionCover_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FunctionCover_assignmentId_startsOn_endsOn_idx" ON "FunctionCover"("assignmentId", "startsOn", "endsOn");

-- CreateIndex
CREATE INDEX "FunctionCover_substituteId_idx" ON "FunctionCover"("substituteId");

-- AddForeignKey
ALTER TABLE "FunctionProfile" ADD CONSTRAINT "FunctionProfile_functionId_fkey" FOREIGN KEY ("functionId") REFERENCES "OrgFunction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FunctionCover" ADD CONSTRAINT "FunctionCover_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "FunctionAssignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FunctionCover" ADD CONSTRAINT "FunctionCover_substituteId_fkey" FOREIGN KEY ("substituteId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "FunctionCover" ADD CONSTRAINT "cover_range" CHECK ("startsOn" <= "endsOn");
