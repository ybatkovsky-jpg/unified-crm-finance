-- E06-01: preserve historical tasks, including deleted/failed/completed rows.
-- Abort rather than automatically choose a winner for historical duplicates.
BEGIN;
LOCK TABLE "Task" IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM "Task" WHERE "templateId" IS NOT NULL AND "plannedDate" IS NOT NULL GROUP BY "templateId","plannedDate" HAVING count(*)>1) THEN
  RAISE EXCEPTION 'E06-01: historical duplicate task occurrences; reconcile explicitly before migration';
 END IF;
END $$;
CREATE UNIQUE INDEX "Task_templateId_plannedDate_key" ON "Task"("templateId","plannedDate");
DROP INDEX "Task_templateId_plannedDate_idx";
COMMIT;
