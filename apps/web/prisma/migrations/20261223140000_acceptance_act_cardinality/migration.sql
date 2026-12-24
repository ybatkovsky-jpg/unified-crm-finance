BEGIN;

LOCK TABLE "AcceptanceAct" IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM "AcceptanceAct"
        WHERE "number" < 1
    ) THEN
        RAISE EXCEPTION 'FIN_B2_INVALID_ACT_NUMBER';
    END IF;
END $$;

CREATE UNIQUE INDEX "AcceptanceAct_projectId_number_key"
ON "AcceptanceAct" ("projectId", "number");

DROP INDEX "AcceptanceAct_projectId_key";

ALTER TABLE "AcceptanceAct"
ADD CONSTRAINT "AcceptanceAct_number_positive"
CHECK ("number" > 0);

COMMIT;
