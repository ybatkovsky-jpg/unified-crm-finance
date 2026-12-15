CREATE TABLE "DealNumberSequence" (
  "year" INTEGER PRIMARY KEY,
  "lastValue" BIGINT NOT NULL CHECK ("lastValue" >= 0)
);
