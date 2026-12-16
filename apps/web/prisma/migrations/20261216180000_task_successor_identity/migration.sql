BEGIN;
LOCK TABLE "Task" IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM "Task" WHERE "parentTaskId" IS NOT NULL GROUP BY "parentTaskId" HAVING count(*)>1) THEN
  RAISE EXCEPTION 'E06-03: historical duplicate task successors; reconcile explicitly before migration';
 END IF;
END $$;
CREATE UNIQUE INDEX "Task_parentTaskId_key" ON "Task" ("parentTaskId");
DROP INDEX "Task_parentTaskId_idx";
COMMIT;
