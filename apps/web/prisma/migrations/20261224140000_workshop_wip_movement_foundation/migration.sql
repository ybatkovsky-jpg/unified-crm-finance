-- FIN-B.3 valued transfer of inventory into production WIP.
CREATE TYPE "WorkshopMovementKind" AS ENUM ('ISSUE_TO_WORKSHOP');

CREATE TABLE "WorkshopWipMovement" (
    "id" TEXT NOT NULL,
    "kind" "WorkshopMovementKind" NOT NULL DEFAULT 'ISSUE_TO_WORKSHOP',
    "warehouseTransactionId" TEXT NOT NULL,
    "inventoryValuationLedgerId" TEXT NOT NULL,
    "warehouseItemId" TEXT NOT NULL,
    "productionId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "bomItemId" TEXT NOT NULL,
    "quantityMicros" BIGINT NOT NULL,
    "valueKopecks" BIGINT NOT NULL,
    "businessDate" DATE NOT NULL,
    "periodKey" CHAR(7) NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkshopWipMovement_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WorkshopWipMovement_warehouseTransactionId_key" ON "WorkshopWipMovement"("warehouseTransactionId");
CREATE UNIQUE INDEX "WorkshopWipMovement_inventoryValuationLedgerId_key" ON "WorkshopWipMovement"("inventoryValuationLedgerId");
CREATE INDEX "WorkshopWipMovement_productionId_warehouseItemId_idx" ON "WorkshopWipMovement"("productionId", "warehouseItemId");
CREATE INDEX "WorkshopWipMovement_projectId_periodKey_idx" ON "WorkshopWipMovement"("projectId", "periodKey");

ALTER TABLE "WorkshopWipMovement" ADD CONSTRAINT "WorkshopWipMovement_warehouseTransactionId_fkey" FOREIGN KEY ("warehouseTransactionId") REFERENCES "WarehouseTransaction"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "WorkshopWipMovement" ADD CONSTRAINT "WorkshopWipMovement_inventoryValuationLedgerId_fkey" FOREIGN KEY ("inventoryValuationLedgerId") REFERENCES "InventoryValuationLedger"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "WorkshopWipMovement" ADD CONSTRAINT "WorkshopWipMovement_warehouseItemId_fkey" FOREIGN KEY ("warehouseItemId") REFERENCES "WarehouseItem"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "WorkshopWipMovement" ADD CONSTRAINT "WorkshopWipMovement_productionId_fkey" FOREIGN KEY ("productionId") REFERENCES "Production"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "WorkshopWipMovement" ADD CONSTRAINT "WorkshopWipMovement_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "WorkshopWipMovement" ADD CONSTRAINT "WorkshopWipMovement_bomItemId_fkey" FOREIGN KEY ("bomItemId") REFERENCES "BOMItem"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "WorkshopWipMovement" ADD CONSTRAINT "WorkshopWipMovement_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "WorkshopWipMovement"
  ADD CONSTRAINT "WorkshopWipMovement_kind_issue_only" CHECK ("kind"::text = 'ISSUE_TO_WORKSHOP'),
  ADD CONSTRAINT "WorkshopWipMovement_quantity_positive" CHECK ("quantityMicros" > 0),
  ADD CONSTRAINT "WorkshopWipMovement_value_nonnegative" CHECK ("valueKopecks" >= 0),
  ADD CONSTRAINT "WorkshopWipMovement_periodKey_format" CHECK ("periodKey" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');

CREATE FUNCTION workshop_wip_movement_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'FIN_WORKSHOP_WIP_MOVEMENT_IMMUTABLE';
END;
$$;
CREATE TRIGGER workshop_wip_movement_no_update_delete
  BEFORE UPDATE OR DELETE ON "WorkshopWipMovement"
  FOR EACH ROW EXECUTE FUNCTION workshop_wip_movement_immutable();
CREATE TRIGGER workshop_wip_movement_no_truncate
  BEFORE TRUNCATE ON "WorkshopWipMovement"
  FOR EACH STATEMENT EXECUTE FUNCTION workshop_wip_movement_immutable();

CREATE FUNCTION workshop_wip_movement_period_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_char(NEW."businessDate", 'YYYY-MM') <> NEW."periodKey" THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_WIP_PERIOD_MISMATCH';
  END IF;
  PERFORM assert_financial_period_open(NEW."businessDate"::timestamp);
  RETURN NEW;
END;
$$;
CREATE TRIGGER workshop_wip_movement_period_guard
  BEFORE INSERT ON "WorkshopWipMovement"
  FOR EACH ROW EXECUTE FUNCTION workshop_wip_movement_period_guard();

-- WIP -> ISSUE direction: a WIP row must point at one exact valued production issue.
CREATE FUNCTION workshop_wip_movement_validate() RETURNS trigger LANGUAGE plpgsql AS $$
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
  SELECT * INTO _ledger FROM "InventoryValuationLedger" WHERE id = NEW."inventoryValuationLedgerId";
  IF NOT FOUND OR _ledger.kind::text <> 'ISSUE' OR _ledger."warehouseTransactionId" IS DISTINCT FROM NEW."warehouseTransactionId" THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_WIP_LEDGER_MISMATCH';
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
CREATE TRIGGER workshop_wip_movement_validate
  BEFORE INSERT ON "WorkshopWipMovement"
  FOR EACH ROW EXECUTE FUNCTION workshop_wip_movement_validate();

-- ISSUE -> WIP direction: an ISSUE ledger for a production-linked out cannot commit without its WIP row.
CREATE FUNCTION workshop_wip_ledger_requires_wip() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  _wt RECORD;
BEGIN
  IF NEW.kind::text <> 'ISSUE' THEN RETURN NULL; END IF;
  SELECT * INTO _wt FROM "WarehouseTransaction" WHERE id = NEW."warehouseTransactionId";
  IF NOT FOUND OR _wt.type <> 'out' OR _wt."productionId" IS NULL THEN RETURN NULL; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "WorkshopWipMovement" w
    WHERE w."warehouseTransactionId" = NEW."warehouseTransactionId"
      AND w."inventoryValuationLedgerId" = NEW.id
      AND w."warehouseItemId" = _wt."warehouseItemId"
      AND w."productionId" = _wt."productionId"
      AND w."projectId" = _wt."projectId"
      AND w."bomItemId" = _wt."bomItemId"
      AND w."quantityMicros" = -NEW."quantityDeltaMicros"
      AND w."valueKopecks" = -NEW."valueDeltaKopecks"
      AND w."businessDate" = NEW."businessDate"
      AND w."periodKey"::text = NEW."periodKey"::text
  ) THEN
    RAISE EXCEPTION 'FIN_WORKSHOP_WIP_REQUIRED';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER workshop_wip_ledger_requires_wip
  AFTER INSERT ON "InventoryValuationLedger"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION workshop_wip_ledger_requires_wip();

-- Alternative warehouse paths cannot commit a production out without the valued ISSUE and WIP pair.
CREATE FUNCTION workshop_wip_out_requires_wip() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.type = 'out' AND NEW."productionId" IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM "InventoryValuationLedger" l
      JOIN "WorkshopWipMovement" w
        ON w."warehouseTransactionId" = NEW.id
       AND w."inventoryValuationLedgerId" = l.id
      WHERE l."warehouseTransactionId" = NEW.id
        AND l.kind::text = 'ISSUE'
        AND w."warehouseItemId" = NEW."warehouseItemId"
        AND w."productionId" = NEW."productionId"
        AND w."projectId" = NEW."projectId"
        AND w."bomItemId" = NEW."bomItemId"
        AND w."quantityMicros" = -l."quantityDeltaMicros"
        AND w."valueKopecks" = -l."valueDeltaKopecks"
        AND w."businessDate" = l."businessDate"
        AND w."periodKey"::text = l."periodKey"::text
    ) THEN
      RAISE EXCEPTION 'FIN_WORKSHOP_WIP_REQUIRED';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER workshop_wip_out_requires_wip
  AFTER INSERT ON "WarehouseTransaction"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION workshop_wip_out_requires_wip();
