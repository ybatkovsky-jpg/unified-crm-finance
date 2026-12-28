-- FIN-B.1 P0-04: deferred trigger must read the current physical row at execution, not a stale NEW tuple.
CREATE OR REPLACE FUNCTION inventory_valuation_physical_reconcile() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_q BIGINT; item_q BIGINT;
BEGIN
  SELECT "quantityMicros" INTO v_q FROM "InventoryValuation" WHERE "warehouseItemId" = NEW.id AND status = 'ACTIVE';
  IF v_q IS NOT NULL THEN
    SELECT round((quantity::numeric) * 1000000)::bigint INTO item_q FROM "WarehouseItem" WHERE id = NEW.id;
    IF item_q IS DISTINCT FROM v_q THEN
      RAISE EXCEPTION 'FIN_INVENTORY_VALUATION_PHYSICAL_MISMATCH';
    END IF;
  END IF;
  RETURN NULL;
END; $$;

-- Same deferred-trigger issue for valuation UPDATE: read the actual current row, not the first intermediate NEW tuple.
CREATE OR REPLACE FUNCTION inventory_valuation_reconcile() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_q BIGINT; v_v BIGINT; s_q NUMERIC; s_v NUMERIC;
BEGIN
  SELECT "quantityMicros", "valueKopecks" INTO v_q, v_v FROM "InventoryValuation" WHERE id = NEW.id;
  SELECT COALESCE(SUM("quantityDeltaMicros"), 0), COALESCE(SUM("valueDeltaKopecks"), 0) INTO s_q, s_v FROM "InventoryValuationLedger" WHERE "valuationId" = NEW.id;
  IF v_q IS NULL OR s_q <> v_q OR s_v <> v_v THEN
    RAISE EXCEPTION 'FIN_INVENTORY_VALUATION_SUM_MISMATCH';
  END IF;
  RETURN NULL;
END; $$;
