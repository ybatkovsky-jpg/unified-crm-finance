-- FIN-B.3 FINAL-02/03/04: preserve source attribution and ledger-to-card integrity after COMMIT.
CREATE OR REPLACE FUNCTION workshop_wip_movement_validate() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  _wt RECORD;
  _ledger RECORD;
  _production RECORD;
BEGIN
  IF NEW."kind"::text <> 'ISSUE_TO_WORKSHOP' THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_WIP_KIND_INVALID';
  END IF;
  SELECT * INTO _wt FROM "WarehouseTransaction" WHERE id = NEW."warehouseTransactionId";
  IF NOT FOUND OR _wt.type <> 'out' OR _wt."productionId" IS NULL THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_WIP_WAREHOUSE_TRANSACTION_MISMATCH';
  END IF;
  SELECT l.*, v."warehouseItemId" AS valuation_warehouse_item_id
    INTO _ledger
    FROM "InventoryValuationLedger" l
    JOIN "InventoryValuation" v ON v.id = l."valuationId"
   WHERE l.id = NEW."inventoryValuationLedgerId";
  IF NOT FOUND OR _ledger.kind::text <> 'ISSUE' OR _ledger."warehouseTransactionId" IS DISTINCT FROM NEW."warehouseTransactionId" THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_WIP_LEDGER_MISMATCH';
  END IF;
  IF _ledger.valuation_warehouse_item_id IS DISTINCT FROM NEW."warehouseItemId" THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_WIP_VALUATION_ITEM_MISMATCH';
  END IF;
  SELECT * INTO _production FROM "Production" WHERE id = NEW."productionId";
  IF NOT FOUND OR _production."projectId" IS DISTINCT FROM NEW."projectId" THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_WIP_PRODUCTION_MISMATCH';
  END IF;
  IF _wt."warehouseItemId" IS DISTINCT FROM NEW."warehouseItemId"
     OR _wt."productionId" IS DISTINCT FROM NEW."productionId"
     OR _wt."projectId" IS DISTINCT FROM NEW."projectId"
     OR _wt."bomItemId" IS DISTINCT FROM NEW."bomItemId" THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_WIP_SOURCE_MISMATCH';
  END IF;
  IF round(_wt.quantity::numeric * 1000000)::bigint <> NEW."quantityMicros" THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_WIP_QUANTITY_MISMATCH';
  END IF;
  IF _ledger."quantityDeltaMicros" <> -NEW."quantityMicros"
     OR _ledger."valueDeltaKopecks" <> -NEW."valueKopecks"
     OR _ledger."businessDate" <> NEW."businessDate"
     OR _ledger."periodKey"::text <> NEW."periodKey"::text THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_WIP_VALUE_MISMATCH';
  END IF;
  RETURN NEW;
END;
$$;

-- InventoryValuation identity cannot be re-pointed to another stock card after creation.
CREATE FUNCTION inventory_valuation_item_identity_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."warehouseItemId" IS DISTINCT FROM OLD."warehouseItemId" THEN
    RAISE EXCEPTION 'FIN_INVENTORY_VALUATION_IDENTITY_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER inventory_valuation_item_identity_immutable
  BEFORE UPDATE OF "warehouseItemId" ON "InventoryValuation"
  FOR EACH ROW EXECUTE FUNCTION inventory_valuation_item_identity_immutable();

-- A financially posted WarehouseTransaction is an immutable source record.
CREATE FUNCTION warehouse_transaction_posted_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "WorkshopWipMovement" w WHERE w."warehouseTransactionId" = OLD.id)
     OR EXISTS (SELECT 1 FROM "InventoryValuationLedger" l WHERE l."warehouseTransactionId" = OLD.id)
     OR EXISTS (SELECT 1 FROM "PurchaseItemReceipt" r WHERE r."warehouseTransactionId" = OLD.id) THEN
    RAISE EXCEPTION 'FIN_WAREHOUSE_TRANSACTION_IMMUTABLE';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER warehouse_transaction_posted_immutable
  BEFORE UPDATE OR DELETE ON "WarehouseTransaction"
  FOR EACH ROW EXECUTE FUNCTION warehouse_transaction_posted_immutable();

CREATE FUNCTION warehouse_transaction_posted_no_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "WarehouseTransaction" wt
    WHERE EXISTS (SELECT 1 FROM "WorkshopWipMovement" w WHERE w."warehouseTransactionId" = wt.id)
       OR EXISTS (SELECT 1 FROM "InventoryValuationLedger" l WHERE l."warehouseTransactionId" = wt.id)
       OR EXISTS (SELECT 1 FROM "PurchaseItemReceipt" r WHERE r."warehouseTransactionId" = wt.id)
  ) THEN
    RAISE EXCEPTION 'FIN_WAREHOUSE_TRANSACTION_IMMUTABLE';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER warehouse_transaction_posted_no_truncate
  BEFORE TRUNCATE ON "WarehouseTransaction"
  FOR EACH STATEMENT EXECUTE FUNCTION warehouse_transaction_posted_no_truncate();
