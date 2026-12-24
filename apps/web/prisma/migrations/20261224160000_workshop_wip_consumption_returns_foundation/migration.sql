-- FIN-B.4.1: workshop WIP consumption/return/scrap/write-off movement model and DB invariants.
ALTER TYPE "WorkshopMovementKind" ADD VALUE 'CONSUMPTION';
ALTER TYPE "WorkshopMovementKind" ADD VALUE 'RETURN_TO_WAREHOUSE';
ALTER TYPE "WorkshopMovementKind" ADD VALUE 'SCRAP';
ALTER TYPE "WorkshopMovementKind" ADD VALUE 'WRITE_OFF';
ALTER TYPE "InventoryValuationKind" ADD VALUE 'WIP_RETURN';
ALTER TYPE "FinanceCostClass" ADD VALUE 'WRITE_OFF';
ALTER TYPE "FinanceCostSourceType" ADD VALUE 'WORKSHOP_WRITE_OFF';

CREATE TABLE "WorkshopWipOperation" (
    "id" TEXT NOT NULL,
    "kind" "WorkshopMovementKind" NOT NULL,
    "productionId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "allocationId" TEXT,
    "reason" TEXT,
    "approvedBy" TEXT,
    "actorId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "businessDate" DATE NOT NULL,
    "periodKey" CHAR(7) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WorkshopWipOperation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "WorkshopWipOperation_kind_outflow" CHECK ("kind"::text <> 'ISSUE_TO_WORKSHOP'),
    CONSTRAINT "WorkshopWipOperation_reason_required" CHECK (
      "kind"::text NOT IN ('SCRAP','WRITE_OFF') OR
      (btrim(COALESCE("reason",'')) <> '' AND "approvedBy" IS NOT NULL)
    ),
    CONSTRAINT "WorkshopWipOperation_periodKey_format" CHECK ("periodKey" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
CREATE UNIQUE INDEX "WorkshopWipOperation_idempotencyKey_key" ON "WorkshopWipOperation"("idempotencyKey");
CREATE INDEX "WorkshopWipOperation_productionId_kind_idx" ON "WorkshopWipOperation"("productionId","kind");
CREATE INDEX "WorkshopWipOperation_projectId_periodKey_idx" ON "WorkshopWipOperation"("projectId","periodKey");
CREATE INDEX "WorkshopWipOperation_allocationId_idx" ON "WorkshopWipOperation"("allocationId");

ALTER TABLE "WorkshopWipOperation" ADD CONSTRAINT "WorkshopWipOperation_productionId_fkey" FOREIGN KEY ("productionId") REFERENCES "Production"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "WorkshopWipOperation" ADD CONSTRAINT "WorkshopWipOperation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "WorkshopWipOperation" ADD CONSTRAINT "WorkshopWipOperation_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES "AcceptanceAllocation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "WorkshopWipOperation" ADD CONSTRAINT "WorkshopWipOperation_approvedBy_fkey" FOREIGN KEY ("approvedBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "WorkshopWipOperation" ADD CONSTRAINT "WorkshopWipOperation_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE FUNCTION workshop_wip_operation_validate() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  _production RECORD;
  _allocation RECORD;
BEGIN
  SELECT id,"projectId" INTO _production FROM "Production" WHERE id=NEW."productionId";
  IF NOT FOUND OR _production."projectId" IS DISTINCT FROM NEW."projectId" THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_OPERATION_PRODUCTION_MISMATCH';
  END IF;
  IF NEW."allocationId" IS NOT NULL THEN
    SELECT a.id,act."projectId" AS project_id INTO _allocation
      FROM "AcceptanceAllocation" a JOIN "AcceptanceAct" act ON act.id=a."acceptanceActId"
     WHERE a.id=NEW."allocationId";
    IF NOT FOUND OR _allocation.project_id IS DISTINCT FROM NEW."projectId" THEN
      RAISE EXCEPTION 'FIN_WORKSHOP_OPERATION_ALLOCATION_MISMATCH';
    END IF;
  END IF;
  IF to_char(NEW."businessDate",'YYYY-MM') <> NEW."periodKey" THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_OPERATION_PERIOD_MISMATCH';
  END IF;
  PERFORM assert_financial_period_open(NEW."businessDate"::timestamp);
  RETURN NEW;
END;
$$;
CREATE TRIGGER workshop_wip_operation_validate BEFORE INSERT ON "WorkshopWipOperation"
  FOR EACH ROW EXECUTE FUNCTION workshop_wip_operation_validate();

CREATE FUNCTION workshop_wip_operation_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'FIN_WORKSHOP_WIP_OPERATION_IMMUTABLE';
END;
$$;
CREATE TRIGGER workshop_wip_operation_no_change BEFORE UPDATE OR DELETE ON "WorkshopWipOperation"
  FOR EACH ROW EXECUTE FUNCTION workshop_wip_operation_immutable();
CREATE TRIGGER workshop_wip_operation_no_truncate BEFORE TRUNCATE ON "WorkshopWipOperation"
  FOR EACH STATEMENT EXECUTE FUNCTION workshop_wip_operation_immutable();

CREATE FUNCTION workshop_wip_operation_requires_movement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "WorkshopWipMovement" WHERE "operationId"=NEW.id) THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_OPERATION_MOVEMENT_REQUIRED';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER workshop_wip_operation_requires_movement
  AFTER INSERT ON "WorkshopWipOperation" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION workshop_wip_operation_requires_movement();

ALTER TABLE "WorkshopWipMovement"
  ALTER COLUMN "warehouseTransactionId" DROP NOT NULL,
  ALTER COLUMN "inventoryValuationLedgerId" DROP NOT NULL,
  ADD COLUMN "operationId" TEXT,
  ADD COLUMN "sourceIssueMovementId" TEXT,
  ADD COLUMN "costEventId" TEXT;
CREATE UNIQUE INDEX "WorkshopWipMovement_costEventId_key" ON "WorkshopWipMovement"("costEventId");
CREATE INDEX "WorkshopWipMovement_operationId_idx" ON "WorkshopWipMovement"("operationId");
CREATE INDEX "WorkshopWipMovement_sourceIssueMovementId_idx" ON "WorkshopWipMovement"("sourceIssueMovementId");
ALTER TABLE "WorkshopWipMovement" ADD CONSTRAINT "WorkshopWipMovement_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "WorkshopWipOperation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "WorkshopWipMovement" ADD CONSTRAINT "WorkshopWipMovement_sourceIssueMovementId_fkey" FOREIGN KEY ("sourceIssueMovementId") REFERENCES "WorkshopWipMovement"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "WorkshopWipMovement" ADD CONSTRAINT "WorkshopWipMovement_costEventId_fkey" FOREIGN KEY ("costEventId") REFERENCES "CostEvent"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "WorkshopWipLot" (
  "sourceIssueMovementId" TEXT NOT NULL,
  "remainingQuantityMicros" BIGINT NOT NULL,
  "remainingValueKopecks" BIGINT NOT NULL,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WorkshopWipLot_pkey" PRIMARY KEY ("sourceIssueMovementId"),
  CONSTRAINT "WorkshopWipLot_quantity_nonnegative" CHECK ("remainingQuantityMicros" >= 0),
  CONSTRAINT "WorkshopWipLot_value_nonnegative" CHECK ("remainingValueKopecks" >= 0),
  CONSTRAINT "WorkshopWipLot_zero_quantity_zero_value" CHECK ("remainingQuantityMicros" <> 0 OR "remainingValueKopecks" = 0)
);
ALTER TABLE "WorkshopWipLot" ADD CONSTRAINT "WorkshopWipLot_sourceIssueMovementId_fkey" FOREIGN KEY ("sourceIssueMovementId") REFERENCES "WorkshopWipMovement"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
INSERT INTO "WorkshopWipLot" ("sourceIssueMovementId","remainingQuantityMicros","remainingValueKopecks","updatedAt")
  SELECT id,"quantityMicros","valueKopecks",CURRENT_TIMESTAMP FROM "WorkshopWipMovement" WHERE "kind"::text='ISSUE_TO_WORKSHOP';

ALTER TABLE "WorkshopWipMovement" DROP CONSTRAINT "WorkshopWipMovement_kind_issue_only";
ALTER TABLE "WorkshopWipMovement" ADD CONSTRAINT "WorkshopWipMovement_kind_shape" CHECK (
  ("kind"::text='ISSUE_TO_WORKSHOP'
     AND "warehouseTransactionId" IS NOT NULL AND "inventoryValuationLedgerId" IS NOT NULL
     AND "operationId" IS NULL AND "sourceIssueMovementId" IS NULL AND "costEventId" IS NULL)
  OR ("kind"::text='RETURN_TO_WAREHOUSE'
     AND "warehouseTransactionId" IS NOT NULL AND "inventoryValuationLedgerId" IS NOT NULL
     AND "operationId" IS NOT NULL AND "sourceIssueMovementId" IS NOT NULL AND "costEventId" IS NULL)
  OR ("kind"::text IN ('CONSUMPTION','SCRAP','WRITE_OFF')
     AND "warehouseTransactionId" IS NULL AND "inventoryValuationLedgerId" IS NULL
     AND "operationId" IS NOT NULL AND "sourceIssueMovementId" IS NOT NULL
     AND (("valueKopecks"=0 AND "costEventId" IS NULL) OR ("valueKopecks">0 AND "costEventId" IS NOT NULL)))
);

ALTER TABLE "InventoryValuationLedger" DROP CONSTRAINT "InventoryValuationLedger_kind_sign";
ALTER TABLE "InventoryValuationLedger" ADD CONSTRAINT "InventoryValuationLedger_kind_sign" CHECK (
  ("kind"::text = 'OPENING' AND (
    ("quantityDeltaMicros" > 0 AND "valueDeltaKopecks" >= 0)
    OR ("quantityDeltaMicros" = 0 AND "valueDeltaKopecks" = 0)
  ))
  OR ("kind"::text IN ('RECEIPT','WIP_RETURN') AND "quantityDeltaMicros" > 0 AND "valueDeltaKopecks" >= 0)
  OR ("kind"::text = 'ISSUE' AND "quantityDeltaMicros" < 0 AND "valueDeltaKopecks" <= 0)
);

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
  UPDATE "WorkshopWipLot"
     SET "remainingQuantityMicros" = _remaining_q - NEW."quantityMicros",
         "remainingValueKopecks" = _remaining_v - NEW."valueKopecks",
         "updatedAt" = CURRENT_TIMESTAMP
   WHERE "sourceIssueMovementId" = _source.id;
  RETURN NEW;
END;
$$;

CREATE FUNCTION workshop_wip_issue_creates_lot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."kind"::text = 'ISSUE_TO_WORKSHOP' THEN
    INSERT INTO "WorkshopWipLot" ("sourceIssueMovementId","remainingQuantityMicros","remainingValueKopecks","updatedAt")
    VALUES (NEW.id,NEW."quantityMicros",NEW."valueKopecks",CURRENT_TIMESTAMP);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER workshop_wip_issue_creates_lot AFTER INSERT ON "WorkshopWipMovement"
  FOR EACH ROW EXECUTE FUNCTION workshop_wip_issue_creates_lot();

CREATE FUNCTION workshop_wip_lot_reconcile() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  _q BIGINT;
  _v BIGINT;
BEGIN
  SELECT m."quantityMicros" - COALESCE((
           SELECT SUM(o."quantityMicros") FROM "WorkshopWipMovement" o WHERE o."sourceIssueMovementId"=m.id
         ),0),
         m."valueKopecks" - COALESCE((
           SELECT SUM(o."valueKopecks") FROM "WorkshopWipMovement" o WHERE o."sourceIssueMovementId"=m.id
         ),0)
    INTO _q,_v
    FROM "WorkshopWipMovement" m
   WHERE m.id=NEW."sourceIssueMovementId" AND m.kind::text='ISSUE_TO_WORKSHOP';
  IF _q IS NULL OR _q <> NEW."remainingQuantityMicros" OR _v <> NEW."remainingValueKopecks" THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_WIP_LOT_RECONCILE_MISMATCH';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER workshop_wip_lot_reconcile
  AFTER INSERT OR UPDATE ON "WorkshopWipLot" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION workshop_wip_lot_reconcile();

CREATE OR REPLACE FUNCTION workshop_wip_ledger_requires_wip() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind::text = 'ISSUE' THEN
    IF EXISTS (
      SELECT 1 FROM "WarehouseTransaction" wt
      WHERE wt.id = NEW."warehouseTransactionId" AND wt.type='out' AND wt."productionId" IS NOT NULL
    ) AND NOT EXISTS (
      SELECT 1 FROM "WorkshopWipMovement" w
      WHERE w."warehouseTransactionId"=NEW."warehouseTransactionId"
        AND w."inventoryValuationLedgerId"=NEW.id
        AND w."quantityMicros"=-NEW."quantityDeltaMicros"
        AND w."valueKopecks"=-NEW."valueDeltaKopecks"
    ) THEN
      RAISE EXCEPTION 'FIN_WORKSHOP_WIP_REQUIRED';
    END IF;
  ELSIF NEW.kind::text = 'WIP_RETURN' THEN
    IF NOT EXISTS (
      SELECT 1 FROM "WorkshopWipMovement" w
      WHERE w."kind"::text='RETURN_TO_WAREHOUSE'
        AND w."warehouseTransactionId"=NEW."warehouseTransactionId"
        AND w."inventoryValuationLedgerId"=NEW.id
        AND w."quantityMicros"=NEW."quantityDeltaMicros"
        AND w."valueKopecks"=NEW."valueDeltaKopecks"
        AND w."businessDate"=NEW."businessDate"
        AND w."periodKey"::text=NEW."periodKey"::text
    ) THEN
      RAISE EXCEPTION 'FIN_WORKSHOP_WIP_RETURN_REQUIRED';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION workshop_wip_out_requires_wip() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.type = 'out' AND NEW."productionId" IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM "InventoryValuationLedger" l
      JOIN "WorkshopWipMovement" w ON w."warehouseTransactionId"=NEW.id AND w."inventoryValuationLedgerId"=l.id
      WHERE l."warehouseTransactionId"=NEW.id AND l.kind::text='ISSUE'
        AND w."warehouseItemId"=NEW."warehouseItemId" AND w."productionId"=NEW."productionId"
        AND w."projectId"=NEW."projectId" AND w."bomItemId"=NEW."bomItemId"
        AND w."quantityMicros"=-l."quantityDeltaMicros" AND w."valueKopecks"=-l."valueDeltaKopecks"
        AND w."businessDate"=l."businessDate" AND w."periodKey"::text=l."periodKey"::text
    ) THEN
      RAISE EXCEPTION 'FIN_WORKSHOP_WIP_REQUIRED';
    END IF;
  ELSIF NEW.type = 'in' THEN
    IF EXISTS (
      SELECT 1 FROM "InventoryValuationLedger" l
      WHERE l."warehouseTransactionId"=NEW.id AND l.kind::text='WIP_RETURN'
    ) AND NOT EXISTS (
      SELECT 1 FROM "InventoryValuationLedger" l
      JOIN "WorkshopWipMovement" w ON w."warehouseTransactionId"=NEW.id AND w."inventoryValuationLedgerId"=l.id
      WHERE l."warehouseTransactionId"=NEW.id AND l.kind::text='WIP_RETURN'
        AND w."kind"::text='RETURN_TO_WAREHOUSE'
        AND w."quantityMicros"=l."quantityDeltaMicros" AND w."valueKopecks"=l."valueDeltaKopecks"
    ) THEN
      RAISE EXCEPTION 'FIN_WORKSHOP_WIP_RETURN_REQUIRED';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION workshop_wip_cost_event_requires_movement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."sourceType"::text IN ('MATERIAL_CONSUMPTION','SCRAP','WORKSHOP_WRITE_OFF')
     AND NEW."entryType"::text = 'ORIGINAL' AND NEW."amountKopecks" > 0
     AND NOT EXISTS (SELECT 1 FROM "WorkshopWipMovement" w WHERE w."costEventId"=NEW.id) THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_WIP_COST_EVENT_LINK_REQUIRED';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER workshop_wip_cost_event_requires_movement
  AFTER INSERT ON "CostEvent" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION workshop_wip_cost_event_requires_movement();
