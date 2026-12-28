-- FIN-B.1 VAL-04/05 deferred reconciliation plus TRUNCATE immutability.
CREATE FUNCTION inventory_valuation_ledger_immutable_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'FIN_INVENTORY_VALUATION_LEDGER_IMMUTABLE'; END; $$;
CREATE TRIGGER inventory_valuation_ledger_no_truncate BEFORE TRUNCATE ON "InventoryValuationLedger" FOR EACH STATEMENT EXECUTE FUNCTION inventory_valuation_ledger_immutable_truncate();

CREATE FUNCTION inventory_valuation_ledger_reconcile() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_q BIGINT; v_v BIGINT; s_q NUMERIC; s_v NUMERIC;
BEGIN
  SELECT "quantityMicros", "valueKopecks" INTO v_q, v_v FROM "InventoryValuation" WHERE id = NEW."valuationId";
  SELECT COALESCE(SUM("quantityDeltaMicros"), 0), COALESCE(SUM("valueDeltaKopecks"), 0) INTO s_q, s_v FROM "InventoryValuationLedger" WHERE "valuationId" = NEW."valuationId";
  IF v_q IS NULL OR s_q <> v_q OR s_v <> v_v THEN
    RAISE EXCEPTION 'FIN_INVENTORY_VALUATION_LEDGER_SUM_MISMATCH';
  END IF;
  RETURN NULL;
END; $$;
CREATE CONSTRAINT TRIGGER inventory_valuation_ledger_reconcile_insert AFTER INSERT ON "InventoryValuationLedger" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_valuation_ledger_reconcile();

CREATE FUNCTION inventory_valuation_reconcile() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s_q NUMERIC; s_v NUMERIC;
BEGIN
  SELECT COALESCE(SUM("quantityDeltaMicros"), 0), COALESCE(SUM("valueDeltaKopecks"), 0) INTO s_q, s_v FROM "InventoryValuationLedger" WHERE "valuationId" = NEW.id;
  IF s_q <> NEW."quantityMicros" OR s_v <> NEW."valueKopecks" THEN
    RAISE EXCEPTION 'FIN_INVENTORY_VALUATION_SUM_MISMATCH';
  END IF;
  RETURN NULL;
END; $$;
CREATE CONSTRAINT TRIGGER inventory_valuation_reconcile_insert AFTER INSERT OR UPDATE ON "InventoryValuation" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_valuation_reconcile();
