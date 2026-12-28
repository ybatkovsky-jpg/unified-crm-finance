BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "WarehouseTransaction"
  DROP CONSTRAINT warehouse_production_issue_shape,
  ADD CONSTRAINT warehouse_production_issue_shape CHECK (
    "productionId" IS NULL OR (
      "bomItemId" IS NOT NULL AND "projectId" IS NOT NULL AND (
        type = 'out' OR (type IN ('reserve','release') AND "reservationId" IS NOT NULL)
      )
    )
  );

CREATE FUNCTION crm_c4_owned_movement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."productionId" IS NOT NULL AND NEW.type IN ('reserve','release') THEN
    IF NOT EXISTS (
      SELECT 1 FROM "WarehouseReservation" r
      WHERE r.id = NEW."reservationId"
        AND r.source = 'production'
        AND r."productionId" = NEW."productionId"
        AND r."warehouseItemId" = NEW."warehouseItemId"
        AND r."projectId" = NEW."projectId"
        AND r."bomItemId" = NEW."bomItemId"
    ) THEN
      RAISE EXCEPTION 'Invalid production-owned reservation movement' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER crm_c4_owned_movement_guard
BEFORE INSERT OR UPDATE ON "WarehouseTransaction"
FOR EACH ROW EXECUTE FUNCTION crm_c4_owned_movement_guard();

COMMIT;
