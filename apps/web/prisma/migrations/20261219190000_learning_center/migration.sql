-- CreateTable
CREATE TABLE "LearningProgram" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "roleCodes" TEXT[],
    "materials" JSONB NOT NULL,
    "questions" JSONB NOT NULL,
    "passPercent" INTEGER NOT NULL,
    "maxAttempts" INTEGER NOT NULL,
    "cooldownMin" INTEGER NOT NULL,
    "dueDays" INTEGER NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" TEXT NOT NULL,

    CONSTRAINT "LearningProgram_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LearningAssignment" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "programId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "acknowledged" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "dueAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LearningAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LearningAttempt" (
    "id" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "questionIds" TEXT[],
    "answers" JSONB NOT NULL,
    "score" INTEGER,
    "passed" BOOLEAN,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMP(3),

    CONSTRAINT "LearningAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LearningProgram_publishedAt_idx" ON "LearningProgram"("publishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "LearningProgram_code_version_key" ON "LearningProgram"("code", "version");

-- CreateIndex
CREATE UNIQUE INDEX "LearningAssignment_taskId_key" ON "LearningAssignment"("taskId");

-- CreateIndex
CREATE INDEX "LearningAssignment_userId_completedAt_idx" ON "LearningAssignment"("userId", "completedAt");

-- CreateIndex
CREATE INDEX "LearningAssignment_dueAt_idx" ON "LearningAssignment"("dueAt");

-- CreateIndex
CREATE UNIQUE INDEX "LearningAssignment_userId_programId_key" ON "LearningAssignment"("userId", "programId");

-- CreateIndex
CREATE UNIQUE INDEX "LearningAttempt_assignmentId_number_key" ON "LearningAttempt"("assignmentId", "number");

-- AddForeignKey
ALTER TABLE "LearningAssignment" ADD CONSTRAINT "LearningAssignment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningAssignment" ADD CONSTRAINT "LearningAssignment_programId_fkey" FOREIGN KEY ("programId") REFERENCES "LearningProgram"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningAssignment" ADD CONSTRAINT "LearningAssignment_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningAttempt" ADD CONSTRAINT "LearningAttempt_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "LearningAssignment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

