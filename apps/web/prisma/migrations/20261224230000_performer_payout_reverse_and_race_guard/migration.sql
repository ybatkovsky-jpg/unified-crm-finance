-- FIN-C.3 remediation R04/R06: reverse cash→SETTLE invariant and serialize linkage with Transaction updates.
CREATE OR REPLACE FUNCTION finance_performer_payout_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  cash "Transaction"%ROWTYPE;
  expected_project TEXT;
  configured_category TEXT;
BEGIN
  IF NEW.kind = 'SETTLE' AND NEW."cashTransactionId" IS NULL THEN RAISE EXCEPTION 'FIN_PERFORMER_SETTLE_CASH_REQUIRED'; END IF;
  IF NEW.kind <> 'SETTLE' AND NEW."cashTransactionId" IS NOT NULL THEN RAISE EXCEPTION 'FIN_PERFORMER_PAYOUT_LINK_KIND'; END IF;
  IF NEW."cashTransactionId" IS NULL THEN RETURN NEW; END IF;
  -- Lock the cash row while validating/creating the link. Concurrent UPDATE either commits first
  -- (we then validate its final amount/period) or waits and later sees the committed ledger link.
  SELECT * INTO cash FROM "Transaction" WHERE id = NEW."cashTransactionId" FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIN_PERFORMER_PAYOUT_CASH_MISSING'; END IF;
  SELECT ce."projectId" INTO expected_project FROM "PerformerLiability" pl JOIN "CostEvent" ce ON ce.id = pl."costEventId" WHERE pl.id = NEW."liabilityId";
  SELECT value INTO configured_category FROM "Setting" WHERE key = 'finance.performerPayoutCategoryId';
  IF cash.type <> 'expense' OR cash.status <> 'confirmed' OR cash."deletedAt" IS NOT NULL OR cash.source <> 'performer_payout' OR cash."invoiceId" IS NOT NULL THEN RAISE EXCEPTION 'FIN_PERFORMER_PAYOUT_CASH_SHAPE'; END IF;
  IF cash."projectId" IS DISTINCT FROM expected_project THEN RAISE EXCEPTION 'FIN_PERFORMER_PAYOUT_CASH_PROJECT'; END IF;
  IF NEW."amountKopecks" >= 0 OR round(cash.amount * 100)::bigint <> -NEW."amountKopecks" THEN RAISE EXCEPTION 'FIN_PERFORMER_PAYOUT_CASH_AMOUNT'; END IF;
  IF configured_category IS NULL OR cash."categoryId" <> configured_category OR NOT EXISTS (SELECT 1 FROM "Category" c WHERE c.id = cash."categoryId" AND c.type = 'expense' AND c."isActive") THEN RAISE EXCEPTION 'FIN_PERFORMER_PAYOUT_CATEGORY_INVALID'; END IF;
  IF to_char(cash.date + interval '10 hours', 'YYYY-MM') <> NEW."periodKey" OR (cash.date + interval '10 hours')::date <> NEW."businessDate" THEN RAISE EXCEPTION 'FIN_PERFORMER_PAYOUT_CASH_PERIOD'; END IF;
  IF cash."externalId" IS DISTINCT FROM NEW."commandKey" THEN RAISE EXCEPTION 'FIN_PERFORMER_PAYOUT_CASH_COMMAND'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION finance_performer_payout_cash_settle_required() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cnt INTEGER;
BEGIN
  IF NEW.source = 'performer_payout' THEN
    SELECT count(*) INTO cnt FROM "PerformerLiabilityLedger" WHERE "cashTransactionId" = NEW.id AND kind = 'SETTLE';
    IF cnt <> 1 THEN RAISE EXCEPTION 'FIN_PERFORMER_PAYOUT_SETTLE_REQUIRED'; END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER finance_performer_payout_cash_settle_required AFTER INSERT OR UPDATE OF source ON "Transaction"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_performer_payout_cash_settle_required();

-- Existing repository immutability trigger also protects against races. The row lock taken by
-- the link guard above serializes any concurrent update with the link creation.
