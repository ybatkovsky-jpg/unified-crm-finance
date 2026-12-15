CREATE FUNCTION bom_has_obligations(bid text) RETURNS boolean LANGUAGE sql VOLATILE AS $$
 SELECT EXISTS(SELECT 1 FROM "BOMItem" b WHERE b."bomId"=bid AND (
 EXISTS(SELECT 1 FROM "PurchaseRequestItem" p WHERE p."bomItemId"=b.id) OR
 EXISTS(SELECT 1 FROM "WarehouseReservation" r WHERE r."bomItemId"=b.id) OR
 EXISTS(SELECT 1 FROM "WarehouseTransaction" w WHERE w."bomItemId"=b.id) OR
 EXISTS(SELECT 1 FROM "InvoiceItem" i WHERE i."bomItemId"=b.id)))
$$;
CREATE FUNCTION guard_bom_obligation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE bid text;
BEGIN
 IF NEW."bomItemId" IS NULL THEN RETURN NEW; END IF;
 SELECT "bomId" INTO bid FROM "BOMItem" WHERE id=NEW."bomItemId";
 IF bid IS NOT NULL THEN PERFORM id FROM "BOM" WHERE id=bid FOR UPDATE; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER bom_obligation_pr BEFORE INSERT OR UPDATE OF "bomItemId" ON "PurchaseRequestItem" FOR EACH ROW EXECUTE FUNCTION guard_bom_obligation();
CREATE TRIGGER bom_obligation_reservation BEFORE INSERT OR UPDATE OF "bomItemId" ON "WarehouseReservation" FOR EACH ROW EXECUTE FUNCTION guard_bom_obligation();
CREATE TRIGGER bom_obligation_warehouse BEFORE INSERT OR UPDATE OF "bomItemId" ON "WarehouseTransaction" FOR EACH ROW EXECUTE FUNCTION guard_bom_obligation();
CREATE TRIGGER bom_obligation_invoice BEFORE INSERT OR UPDATE OF "bomItemId" ON "InvoiceItem" FOR EACH ROW EXECUTE FUNCTION guard_bom_obligation();
