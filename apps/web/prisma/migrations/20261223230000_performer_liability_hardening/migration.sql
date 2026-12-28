-- Vera review round55 hardening for performer liability. Do not rewrite published migration86.
ALTER TABLE "PerformerLiabilityLedger"
  ADD COLUMN "sequence" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "commandKey" TEXT;

-- Existing ledger rows: designer-bonus rows carry :liability:accrue|settle suffix;
-- settlement rows already use the command key as idempotencyKey.
UPDATE "PerformerLiabilityLedger"
SET "commandKey" = regexp_replace("idempotencyKey", ':liability:(accrue|settle)$', '')
WHERE "commandKey" IS NULL;

ALTER TABLE "PerformerLiabilityLedger"
  ALTER COLUMN "commandKey" SET NOT NULL,
  ADD CONSTRAINT "PerformerLiabilityLedger_sequence_nonnegative" CHECK ("sequence" >= 0),
  ADD CONSTRAINT "PerformerLiabilityLedger_command_fkey"
    FOREIGN KEY ("commandKey") REFERENCES "FinancialCommand"("idempotencyKey")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE INDEX "PerformerLiabilityLedger_commandKey_idx"
  ON "PerformerLiabilityLedger"("commandKey");

ALTER TABLE "PerformerLiability"
  ADD CONSTRAINT "PerformerLiability_status_balance"
  CHECK (
    ("status" = 'OPEN' AND "outstandingKopecks" = "amountKopecks")
    OR ("status" = 'PARTIAL' AND "outstandingKopecks" > 0 AND "outstandingKopecks" < "amountKopecks")
    OR ("status" = 'SETTLED' AND "outstandingKopecks" = 0)
  ),
  ADD CONSTRAINT "PerformerLiability_id_costEvent_key" UNIQUE ("id", "costEventId");

ALTER TABLE "PerformerLiabilityLedger"
  ADD CONSTRAINT "PerformerLiabilityLedger_direction"
  CHECK (
    ("kind" = 'ACCRUE' AND "amountKopecks" > 0)
    OR ("kind" = 'SETTLE' AND "amountKopecks" < 0)
    OR ("kind" IN ('ADJUST', 'REVERSE'))
  ),
  ADD CONSTRAINT "PerformerLiabilityLedger_source_fkey"
    FOREIGN KEY ("liabilityId", "costEventId")
    REFERENCES "PerformerLiability" ("id", "costEventId")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE INDEX "PerformerLiabilityLedger_liabilityId_createdAt_sequence_idx"
  ON "PerformerLiabilityLedger"("liabilityId", "createdAt", "sequence");

CREATE FUNCTION finance_performer_ledger_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'FIN_PERFORMER_LEDGER_APPEND_ONLY: updates/deletes are forbidden' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER finance_performer_ledger_append_only
  BEFORE UPDATE OR DELETE ON "PerformerLiabilityLedger"
  FOR EACH ROW EXECUTE FUNCTION finance_performer_ledger_immutable();

CREATE FUNCTION finance_performer_ledger_period_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_char(NEW."businessDate", 'YYYY-MM') <> NEW."periodKey" THEN
    RAISE EXCEPTION 'FIN_PERFORMER_PERIOD_KEY_MISMATCH: periodKey must equal businessDate YYYY-MM' USING ERRCODE = '23514';
  END IF;
  PERFORM assert_financial_period_open(NEW."businessDate"::timestamp);
  RETURN NEW;
END $$;
CREATE TRIGGER finance_performer_ledger_period
  BEFORE INSERT ON "PerformerLiabilityLedger"
  FOR EACH ROW EXECUTE FUNCTION finance_performer_ledger_period_guard();

CREATE FUNCTION finance_performer_ledger_balance_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  expected bigint;
  actual bigint;
BEGIN
  SELECT "outstandingKopecks" INTO expected FROM "PerformerLiability" WHERE id = NEW."liabilityId";
  IF expected IS NULL THEN RETURN NULL; END IF;
  SELECT COALESCE(SUM("amountKopecks"), 0) INTO actual FROM "PerformerLiabilityLedger" WHERE "liabilityId" = NEW."liabilityId";
  IF expected <> actual THEN
    RAISE EXCEPTION 'FIN_PERFORMER_BALANCE_MISMATCH: ledger sum % does not equal outstanding %', actual, expected USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE FUNCTION finance_performer_liability_balance_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  actual bigint;
BEGIN
  SELECT COALESCE(SUM("amountKopecks"), 0) INTO actual FROM "PerformerLiabilityLedger" WHERE "liabilityId" = NEW."id";
  IF NEW."outstandingKopecks" <> actual THEN
    RAISE EXCEPTION 'FIN_PERFORMER_BALANCE_MISMATCH: ledger sum % does not equal outstanding %', actual, NEW."outstandingKopecks" USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER finance_performer_ledger_balance
  AFTER INSERT ON "PerformerLiabilityLedger"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_performer_ledger_balance_check();
CREATE CONSTRAINT TRIGGER finance_performer_liability_balance
  AFTER INSERT OR UPDATE ON "PerformerLiability"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_performer_liability_balance_check();
