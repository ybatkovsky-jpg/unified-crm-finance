-- FIN-C.3: new performer payouts are linked atomically to their confirmed cash expense.
ALTER TABLE "PerformerLiabilityLedger" ADD COLUMN "cashTransactionId" TEXT;
CREATE UNIQUE INDEX "PerformerLiabilityLedger_cashTransactionId_key" ON "PerformerLiabilityLedger"("cashTransactionId");
ALTER TABLE "PerformerLiabilityLedger" ADD CONSTRAINT "PerformerLiabilityLedger_cashTransactionId_fkey"
  FOREIGN KEY ("cashTransactionId") REFERENCES "Transaction"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE FUNCTION finance_performer_payout_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  cash "Transaction"%ROWTYPE;
  expected_project TEXT;
  configured_category TEXT;
BEGIN
  IF NEW.kind = 'SETTLE' AND NEW."cashTransactionId" IS NULL THEN
    RAISE EXCEPTION 'FIN_PERFORMER_SETTLE_CASH_REQUIRED';
  END IF;
  IF NEW.kind <> 'SETTLE' AND NEW."cashTransactionId" IS NOT NULL THEN
    RAISE EXCEPTION 'FIN_PERFORMER_PAYOUT_LINK_KIND';
  END IF;
  IF NEW."cashTransactionId" IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO cash FROM "Transaction" WHERE id = NEW."cashTransactionId";
  IF NOT FOUND THEN RAISE EXCEPTION 'FIN_PERFORMER_PAYOUT_CASH_MISSING'; END IF;
  SELECT ce."projectId" INTO expected_project FROM "PerformerLiability" pl JOIN "CostEvent" ce ON ce.id = pl."costEventId" WHERE pl.id = NEW."liabilityId";
  SELECT value INTO configured_category FROM "Setting" WHERE key = 'finance.performerPayoutCategoryId';
  IF cash.type <> 'expense' OR cash.status <> 'confirmed' OR cash."deletedAt" IS NOT NULL OR cash.source <> 'performer_payout' OR cash."invoiceId" IS NOT NULL THEN
    RAISE EXCEPTION 'FIN_PERFORMER_PAYOUT_CASH_SHAPE';
  END IF;
  IF cash."projectId" IS DISTINCT FROM expected_project THEN RAISE EXCEPTION 'FIN_PERFORMER_PAYOUT_CASH_PROJECT'; END IF;
  IF NEW."amountKopecks" >= 0 OR round(cash.amount * 100)::bigint <> -NEW."amountKopecks" THEN RAISE EXCEPTION 'FIN_PERFORMER_PAYOUT_CASH_AMOUNT'; END IF;
  IF configured_category IS NULL OR cash."categoryId" <> configured_category OR NOT EXISTS (SELECT 1 FROM "Category" c WHERE c.id = cash."categoryId" AND c.type = 'expense' AND c."isActive") THEN
    RAISE EXCEPTION 'FIN_PERFORMER_PAYOUT_CATEGORY_INVALID';
  END IF;
  IF to_char(cash.date + interval '10 hours', 'YYYY-MM') <> NEW."periodKey" OR (cash.date + interval '10 hours')::date <> NEW."businessDate" THEN
    RAISE EXCEPTION 'FIN_PERFORMER_PAYOUT_CASH_PERIOD';
  END IF;
  IF cash."externalId" IS DISTINCT FROM NEW."commandKey" THEN RAISE EXCEPTION 'FIN_PERFORMER_PAYOUT_CASH_COMMAND'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_performer_payout_link_guard BEFORE INSERT ON "PerformerLiabilityLedger"
  FOR EACH ROW EXECUTE FUNCTION finance_performer_payout_link_guard();

CREATE FUNCTION finance_performer_payout_cash_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "PerformerLiabilityLedger" WHERE "cashTransactionId" = OLD.id) THEN
    RAISE EXCEPTION 'FIN_PERFORMER_PAYOUT_CASH_IMMUTABLE';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_performer_payout_cash_immutable BEFORE UPDATE OR DELETE ON "Transaction"
  FOR EACH ROW EXECUTE FUNCTION finance_performer_payout_cash_immutable();
CREATE FUNCTION finance_performer_payout_cash_no_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "Transaction" t JOIN "PerformerLiabilityLedger" l ON l."cashTransactionId" = t.id) THEN
    RAISE EXCEPTION 'FIN_PERFORMER_PAYOUT_CASH_IMMUTABLE';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER finance_performer_payout_cash_no_truncate BEFORE TRUNCATE ON "Transaction"
  FOR EACH STATEMENT EXECUTE FUNCTION finance_performer_payout_cash_no_truncate();
