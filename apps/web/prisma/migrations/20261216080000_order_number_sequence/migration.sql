-- Additive: no historical number or relationship is rewritten.
CREATE TABLE "OrderNumberSequence" (
  year INTEGER PRIMARY KEY CHECK (year BETWEEN 1000 AND 9999),
  "lastValue" BIGINT NOT NULL CHECK ("lastValue">=0)
);
