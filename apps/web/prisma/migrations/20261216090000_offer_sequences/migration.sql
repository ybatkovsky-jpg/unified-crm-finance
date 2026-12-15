CREATE TABLE "CommercialOfferNumberSequence" (
  "year" INTEGER PRIMARY KEY,
  "lastValue" BIGINT NOT NULL CHECK ("lastValue" >= 0)
);
-- Inspect historical duplicates without changing historical rows.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "CommercialOffer" GROUP BY "dealId", version HAVING count(*) > 1) THEN
    CREATE UNIQUE INDEX "CommercialOffer_dealId_version_key" ON "CommercialOffer"("dealId", version);
  ELSE
    RAISE WARNING 'Historical CommercialOffer versions duplicated; unique index deferred for reconciliation';
  END IF;
END $$;
