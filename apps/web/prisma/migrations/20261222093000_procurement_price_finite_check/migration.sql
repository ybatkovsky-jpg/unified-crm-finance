-- OPS-FIX-01D hardening: PostgreSQL numeric accepts NaN/Infinity, and NaN
-- compares greater than every non-NaN numeric value. Replace the earlier
-- nonnegative-only price check with a finite nonnegative check.
ALTER TABLE "PurchaseRequestItem"
DROP CONSTRAINT "PurchaseRequestItem_price_nonnegative_check";

ALTER TABLE "PurchaseRequestItem"
ADD CONSTRAINT "PurchaseRequestItem_price_nonnegative_finite_check"
CHECK (
  "price" >= 0
  AND "price" <> 'NaN'::numeric
  AND "price" < 'Infinity'::numeric
);
