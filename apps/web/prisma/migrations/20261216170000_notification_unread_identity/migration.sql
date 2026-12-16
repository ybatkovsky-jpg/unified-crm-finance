-- E06-02: preserve all history; require explicit reconciliation of existing unread duplicates.
BEGIN;
LOCK TABLE "Notification" IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM "Notification" WHERE NOT "isRead" AND "dedupeKey" IS NOT NULL GROUP BY "userId","dedupeKey" HAVING count(*)>1) THEN
  RAISE EXCEPTION 'E06-02: historical duplicate unread notification keys; reconcile explicitly before migration';
 END IF;
END $$;
CREATE UNIQUE INDEX "Notification_unread_dedupe_key" ON "Notification" ("userId","dedupeKey") WHERE NOT "isRead" AND "dedupeKey" IS NOT NULL;
COMMIT;
