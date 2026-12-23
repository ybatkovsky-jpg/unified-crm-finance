-- Vera round65: deferred balance trigger must read the current liability row at execution time,
-- not the potentially intermediate NEW tuple from an earlier UPDATE in the same transaction.
BEGIN;
CREATE OR REPLACE FUNCTION finance_performer_liability_balance_check()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  expected bigint;
  actual bigint;
BEGIN
  SELECT "outstandingKopecks" INTO expected FROM "PerformerLiability" WHERE id = NEW."id";
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT COALESCE(SUM("amountKopecks"), 0) INTO actual FROM "PerformerLiabilityLedger" WHERE "liabilityId" = NEW."id";
  IF expected <> actual THEN
    RAISE EXCEPTION 'FIN_PERFORMER_BALANCE_MISMATCH: ledger sum % does not equal outstanding %', actual, expected USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

-- Deterministic unique ordering inside one liability. Backfill from append history before adding uniqueness.
-- Migration87 installed the append-only trigger; owner migration must temporarily disable it
-- to assign sequence numbers to already existing rows, then restore it in the same transaction.
ALTER TABLE "PerformerLiabilityLedger" DISABLE TRIGGER finance_performer_ledger_append_only;

WITH numbered AS (
  SELECT id, row_number() OVER (PARTITION BY "liabilityId" ORDER BY "sequence", "createdAt", id) - 1 AS rn
  FROM "PerformerLiabilityLedger"
)
UPDATE "PerformerLiabilityLedger" l SET "sequence" = numbered.rn
FROM numbered WHERE l.id = numbered.id;

ALTER TABLE "PerformerLiabilityLedger" ENABLE TRIGGER finance_performer_ledger_append_only;

CREATE UNIQUE INDEX "PerformerLiabilityLedger_liabilityId_sequence_key"
  ON "PerformerLiabilityLedger"("liabilityId", "sequence");
COMMIT;
