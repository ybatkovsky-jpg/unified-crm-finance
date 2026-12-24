-- B1 follow-up discovered by B2: Vera design allows activating a new empty stock card with OPENING 0/0.
ALTER TABLE "InventoryValuationLedger" DROP CONSTRAINT "InventoryValuationLedger_kind_sign";
ALTER TABLE "InventoryValuationLedger" ADD CONSTRAINT "InventoryValuationLedger_kind_sign" CHECK (
  ("kind" = 'OPENING' AND (
    ("quantityDeltaMicros" > 0 AND "valueDeltaKopecks" >= 0)
    OR ("quantityDeltaMicros" = 0 AND "valueDeltaKopecks" = 0)
  ))
  OR ("kind" = 'RECEIPT' AND "quantityDeltaMicros" > 0 AND "valueDeltaKopecks" >= 0)
  OR ("kind" = 'ISSUE' AND "quantityDeltaMicros" < 0 AND "valueDeltaKopecks" <= 0)
);
