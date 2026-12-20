-- CreateTable
CREATE TABLE "TaskControl" (
    "taskId" TEXT NOT NULL,
    "requiresAcceptance" BOOLEAN NOT NULL DEFAULT false,
    "requiresReview" BOOLEAN NOT NULL DEFAULT false,
    "reviewerId" TEXT,
    "acceptedBy" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "phase" TEXT NOT NULL DEFAULT 'pending',

    CONSTRAINT "TaskControl_pkey" PRIMARY KEY ("taskId")
);

-- CreateTable
CREATE TABLE "TaskObserver" (
    "taskId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "TaskObserver_pkey" PRIMARY KEY ("taskId","userId")
);

-- CreateTable
CREATE TABLE "TaskControlEvent" (
    "id" SERIAL NOT NULL,
    "taskId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaskControlEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TaskControl_reviewerId_idx" ON "TaskControl"("reviewerId");

-- CreateIndex
CREATE INDEX "TaskObserver_userId_idx" ON "TaskObserver"("userId");

-- CreateIndex
CREATE INDEX "TaskControlEvent_taskId_id_idx" ON "TaskControlEvent"("taskId", "id");

-- AddForeignKey
ALTER TABLE "TaskControl" ADD CONSTRAINT "TaskControl_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskControl" ADD CONSTRAINT "TaskControl_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskControl" ADD CONSTRAINT "TaskControl_acceptedBy_fkey" FOREIGN KEY ("acceptedBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskObserver" ADD CONSTRAINT "TaskObserver_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskObserver" ADD CONSTRAINT "TaskObserver_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskControlEvent" ADD CONSTRAINT "TaskControlEvent_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "TaskControl"("taskId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskControlEvent" ADD CONSTRAINT "TaskControlEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

