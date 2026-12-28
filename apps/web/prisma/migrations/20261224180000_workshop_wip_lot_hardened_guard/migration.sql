-- FIN-B.4 REVIEW-07: internal lot writes require transaction-local token, not pg_trigger_depth().
CREATE OR REPLACE FUNCTION workshop_wip_movement_validate() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  _wt RECORD;
  _ledger RECORD;
  _production RECORD;
  _operation RECORD;
  _source RECORD;
  _lot RECORD;
  _cost RECORD;
  _remaining_q BIGINT;
  _remaining_v BIGINT;
  _expected_v BIGINT;
  _expected_source TEXT;
  _expected_class TEXT;
BEGIN
  IF NEW."kind"::text = 'ISSUE_TO_WORKSHOP' THEN
    SELECT * INTO _wt FROM "WarehouseTransaction" WHERE id = NEW."warehouseTransactionId";
    IF NOT FOUND OR _wt.type <> 'out' OR _wt."productionId" IS NULL THEN
      RAISE EXCEPTION 'FIN_WORKSHOP_WIP_WAREHOUSE_TRANSACTION_MISMATCH';
    END IF;
    SELECT l.*, v."warehouseItemId" AS valuation_warehouse_item_id
      INTO _ledger
      FROM "InventoryValuationLedger" l JOIN "InventoryValuation" v ON v.id = l."valuationId"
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
  END IF;

  SELECT * INTO _operation FROM "WorkshopWipOperation" WHERE id = NEW."operationId";
  IF NOT FOUND OR _operation.kind::text <> NEW."kind"::text
     OR _operation."productionId" IS DISTINCT FROM NEW."productionId"
     OR _operation."projectId" IS DISTINCT FROM NEW."projectId"
     OR _operation."businessDate" IS DISTINCT FROM NEW."businessDate"
     OR _operation."periodKey"::text IS DISTINCT FROM NEW."periodKey"::text
     OR _operation."actorId" IS DISTINCT FROM NEW."createdBy" THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_WIP_OPERATION_MISMATCH';
  END IF;
  SELECT * INTO _source FROM "WorkshopWipMovement" WHERE id = NEW."sourceIssueMovementId";
  IF NOT FOUND OR _source.kind::text <> 'ISSUE_TO_WORKSHOP'
     OR _source."productionId" IS DISTINCT FROM NEW."productionId"
     OR _source."projectId" IS DISTINCT FROM NEW."projectId"
     OR _source."bomItemId" IS DISTINCT FROM NEW."bomItemId"
     OR _source."warehouseItemId" IS DISTINCT FROM NEW."warehouseItemId" THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_WIP_SOURCE_ISSUE_MISMATCH';
  END IF;

  IF NEW."kind"::text = 'RETURN_TO_WAREHOUSE' THEN
    SELECT * INTO _wt FROM "WarehouseTransaction" WHERE id = NEW."warehouseTransactionId";
    IF NOT FOUND OR _wt.type <> 'in'
       OR _wt."warehouseItemId" IS DISTINCT FROM NEW."warehouseItemId"
       OR _wt."projectId" IS DISTINCT FROM NEW."projectId"
       OR _wt."bomItemId" IS DISTINCT FROM NEW."bomItemId" THEN
      RAISE EXCEPTION 'FIN_WORKSHOP_WIP_RETURN_WAREHOUSE_MISMATCH';
    END IF;
    IF round(_wt.quantity::numeric * 1000000)::bigint <> NEW."quantityMicros" THEN
      RAISE EXCEPTION 'FIN_WORKSHOP_WIP_RETURN_QUANTITY_MISMATCH';
    END IF;
    SELECT l.*, v."warehouseItemId" AS valuation_warehouse_item_id
      INTO _ledger
      FROM "InventoryValuationLedger" l JOIN "InventoryValuation" v ON v.id = l."valuationId"
     WHERE l.id = NEW."inventoryValuationLedgerId";
    IF NOT FOUND OR _ledger.kind::text <> 'WIP_RETURN'
       OR _ledger."warehouseTransactionId" IS DISTINCT FROM NEW."warehouseTransactionId"
       OR _ledger.valuation_warehouse_item_id IS DISTINCT FROM NEW."warehouseItemId" THEN
      RAISE EXCEPTION 'FIN_WORKSHOP_WIP_RETURN_LEDGER_MISMATCH';
    END IF;
    IF _ledger."quantityDeltaMicros" <> NEW."quantityMicros"
       OR _ledger."valueDeltaKopecks" <> NEW."valueKopecks"
       OR _ledger."businessDate" <> NEW."businessDate"
       OR _ledger."periodKey"::text <> NEW."periodKey"::text THEN
      RAISE EXCEPTION 'FIN_WORKSHOP_WIP_RETURN_VALUE_MISMATCH';
    END IF;
  ELSE
    IF NEW."warehouseTransactionId" IS NOT NULL OR NEW."inventoryValuationLedgerId" IS NOT NULL THEN
      RAISE EXCEPTION 'FIN_WORKSHOP_WIP_OUTFLOW_WAREHOUSE_LINK_INVALID';
    END IF;
    IF NEW."valueKopecks" = 0 THEN
      IF NEW."costEventId" IS NOT NULL THEN
        RAISE EXCEPTION 'FIN_WORKSHOP_WIP_ZERO_VALUE_COST_INVALID';
      END IF;
    ELSE
      IF NEW."costEventId" IS NULL THEN
        RAISE EXCEPTION 'FIN_WORKSHOP_WIP_COST_EVENT_REQUIRED';
      END IF;
      IF NEW."kind"::text = 'CONSUMPTION' THEN
        _expected_source := 'MATERIAL_CONSUMPTION'; _expected_class := 'MATERIALS';
      ELSIF NEW."kind"::text = 'SCRAP' THEN
        _expected_source := 'SCRAP'; _expected_class := 'SCRAP';
      ELSE
        _expected_source := 'WORKSHOP_WRITE_OFF'; _expected_class := 'WRITE_OFF';
      END IF;
      SELECT * INTO _cost FROM "CostEvent" WHERE id = NEW."costEventId";
      IF NOT FOUND OR _cost."amountKopecks" <> NEW."valueKopecks"
         OR _cost."projectId" IS DISTINCT FROM NEW."projectId"
         OR _cost."allocationId" IS DISTINCT FROM _operation."allocationId"
         OR _cost."sourceType"::text <> _expected_source
         OR _cost."costClass"::text <> _expected_class
         OR _cost."entryType"::text <> 'ORIGINAL'
         OR _cost."businessDate" IS DISTINCT FROM NEW."businessDate"
         OR _cost."periodKey"::text IS DISTINCT FROM NEW."periodKey"::text
         OR _cost."sourceId" IS DISTINCT FROM NEW.id
         OR _cost."sourceRevision" <> 1 THEN
        RAISE EXCEPTION 'FIN_WORKSHOP_WIP_COST_EVENT_MISMATCH';
      END IF;
    END IF;
  END IF;

  SELECT * INTO _lot FROM "WorkshopWipLot" WHERE "sourceIssueMovementId" = _source.id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_WIP_LOT_MISSING';
  END IF;
  _remaining_q := _lot."remainingQuantityMicros";
  _remaining_v := _lot."remainingValueKopecks";
  IF _remaining_q <= 0 OR _remaining_v < 0 OR NEW."quantityMicros" > _remaining_q THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_WIP_OVERFLOW';
  END IF;
  IF NEW."quantityMicros" = _remaining_q THEN
    _expected_v := _remaining_v;
  ELSE
    _expected_v := round((_remaining_v::numeric * NEW."quantityMicros"::numeric) / _remaining_q::numeric)::bigint;
  END IF;
  IF NEW."valueKopecks" <> _expected_v THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_WIP_OUTFLOW_VALUE_MISMATCH';
  END IF;
  PERFORM set_config('app.workshop_wip_internal','b4-lot-internal-6f1c9d0a3e2b4c7f',true);
  UPDATE "WorkshopWipLot"
     SET "remainingQuantityMicros" = _remaining_q - NEW."quantityMicros",
         "remainingValueKopecks" = _remaining_v - NEW."valueKopecks",
         "updatedAt" = CURRENT_TIMESTAMP
   WHERE "sourceIssueMovementId" = _source.id;
  PERFORM set_config('app.workshop_wip_internal','',true);
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION workshop_wip_issue_creates_lot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."kind"::text = 'ISSUE_TO_WORKSHOP' THEN
    PERFORM set_config('app.workshop_wip_internal','b4-lot-internal-6f1c9d0a3e2b4c7f',true);
    INSERT INTO "WorkshopWipLot" ("sourceIssueMovementId","remainingQuantityMicros","remainingValueKopecks","updatedAt")
    VALUES (NEW.id,NEW."quantityMicros",NEW."valueKopecks",CURRENT_TIMESTAMP);
    PERFORM set_config('app.workshop_wip_internal','',true);
  END IF;
  RETURN NULL;
END;
$$;
CREATE OR REPLACE FUNCTION workshop_wip_lot_internal_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('app.workshop_wip_internal', true) = 'b4-lot-internal-6f1c9d0a3e2b4c7f' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'FIN_WORKSHOP_WIP_LOT_IMMUTABLE';
END;
$$;
