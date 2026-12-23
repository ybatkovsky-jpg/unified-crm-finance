-- FIN-B.1 INV-19: an ACTIVE valuation and the physical WarehouseItem quantity must match at COMMIT.
CREATE FUNCTION inventory_valuation_physical_reconcile() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_q BIGINT; item_q BIGINT;
BEGIN
  SELECT "quantityMicros" INTO v_q FROM "InventoryValuation" WHERE "warehouseItemId" = NEW.id AND status = 'ACTIVE';
  IF v_q IS NOT NULL THEN
    item_q := round((NEW.quantity::numeric) * 1000000)::bigint;
    IF item_q <> v_q THEN
      RAISE EXCEPTION 'FIN_INVENTORY_VALUATION_PHYSICAL_MISMATCH';
    END IF;
  END IF;
  RETURN NULL;
END; $$;
CREATE CONSTRAINT TRIGGER inventory_valuation_physical_item_guard AFTER INSERT OR UPDATE OF quantity ON "WarehouseItem" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_valuation_physical_reconcile();
