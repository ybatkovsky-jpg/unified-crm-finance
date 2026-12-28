-- CreateEnum
CREATE TYPE "PurchaseReceiptAccountingStatus" AS ENUM ('LEGACY', 'ACTIVE');

-- CreateEnum
CREATE TYPE "PurchaseItemReceiptSourceKind" AS ENUM ('DIRECT', 'DELIVERY');

-- DropIndex
DROP INDEX "WarehouseTransaction_purchaseRequestItemId_key";

-- AlterTable
ALTER TABLE "PurchaseRequestItem" ADD COLUMN     "receiptAccountingStatus" "PurchaseReceiptAccountingStatus" NOT NULL DEFAULT 'LEGACY',
ADD COLUMN     "receivedQuantityMicros" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "receivedValueKopecks" BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "PurchaseItemReceipt" (
    "id" TEXT NOT NULL,
    "purchaseRequestItemId" TEXT NOT NULL,
    "warehouseItemId" TEXT NOT NULL,
    "warehouseTransactionId" TEXT NOT NULL,
    "inventoryValuationLedgerId" TEXT NOT NULL,
    "quantityMicros" BIGINT NOT NULL,
    "valueKopecks" BIGINT NOT NULL,
    "sourceKind" "PurchaseItemReceiptSourceKind" NOT NULL,
    "deliveryId" TEXT,
    "invoiceLineId" TEXT,
    "sourceDocumentRef" TEXT,
    "actorId" TEXT NOT NULL,
    "commandKey" TEXT NOT NULL,
    "entryKey" TEXT NOT NULL,
    "businessDate" DATE NOT NULL,
    "periodKey" CHAR(7) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PurchaseItemReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseItemReceipt_warehouseTransactionId_key" ON "PurchaseItemReceipt"("warehouseTransactionId");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseItemReceipt_inventoryValuationLedgerId_key" ON "PurchaseItemReceipt"("inventoryValuationLedgerId");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseItemReceipt_entryKey_key" ON "PurchaseItemReceipt"("entryKey");

-- CreateIndex
CREATE INDEX "PurchaseItemReceipt_purchaseRequestItemId_idx" ON "PurchaseItemReceipt"("purchaseRequestItemId");

-- CreateIndex
CREATE INDEX "PurchaseItemReceipt_warehouseItemId_idx" ON "PurchaseItemReceipt"("warehouseItemId");

-- CreateIndex
CREATE INDEX "PurchaseItemReceipt_deliveryId_idx" ON "PurchaseItemReceipt"("deliveryId");

-- CreateIndex
CREATE INDEX "PurchaseItemReceipt_invoiceLineId_idx" ON "PurchaseItemReceipt"("invoiceLineId");

-- CreateIndex
CREATE INDEX "PurchaseItemReceipt_commandKey_idx" ON "PurchaseItemReceipt"("commandKey");

-- CreateIndex
CREATE INDEX "PurchaseItemReceipt_periodKey_idx" ON "PurchaseItemReceipt"("periodKey");

-- CreateIndex
CREATE INDEX "WarehouseTransaction_purchaseRequestItemId_idx" ON "WarehouseTransaction"("purchaseRequestItemId");

-- AddForeignKey
ALTER TABLE "PurchaseItemReceipt" ADD CONSTRAINT "PurchaseItemReceipt_purchaseRequestItemId_fkey" FOREIGN KEY ("purchaseRequestItemId") REFERENCES "PurchaseRequestItem"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PurchaseItemReceipt" ADD CONSTRAINT "PurchaseItemReceipt_warehouseItemId_fkey" FOREIGN KEY ("warehouseItemId") REFERENCES "WarehouseItem"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PurchaseItemReceipt" ADD CONSTRAINT "PurchaseItemReceipt_warehouseTransactionId_fkey" FOREIGN KEY ("warehouseTransactionId") REFERENCES "WarehouseTransaction"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PurchaseItemReceipt" ADD CONSTRAINT "PurchaseItemReceipt_inventoryValuationLedgerId_fkey" FOREIGN KEY ("inventoryValuationLedgerId") REFERENCES "InventoryValuationLedger"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PurchaseItemReceipt" ADD CONSTRAINT "PurchaseItemReceipt_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "Delivery"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PurchaseItemReceipt" ADD CONSTRAINT "PurchaseItemReceipt_invoiceLineId_fkey" FOREIGN KEY ("invoiceLineId") REFERENCES "InvoiceItem"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PurchaseItemReceipt" ADD CONSTRAINT "PurchaseItemReceipt_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PurchaseItemReceipt" ADD CONSTRAINT "PurchaseItemReceipt_commandKey_fkey" FOREIGN KEY ("commandKey") REFERENCES "FinancialCommand"("idempotencyKey") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- FIN-B.2 database invariants.
ALTER TABLE "PurchaseItemReceipt" ADD CONSTRAINT "PurchaseItemReceipt_positive_quantity" CHECK ("quantityMicros" > 0);
ALTER TABLE "PurchaseItemReceipt" ADD CONSTRAINT "PurchaseItemReceipt_nonnegative_value" CHECK ("valueKopecks" >= 0);
ALTER TABLE "PurchaseItemReceipt" ADD CONSTRAINT "PurchaseItemReceipt_period_format" CHECK ("periodKey" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
ALTER TABLE "PurchaseRequestItem" ADD CONSTRAINT "PurchaseRequestItem_receipt_totals_nonnegative" CHECK ("receivedQuantityMicros" >= 0 AND "receivedValueKopecks" >= 0);

CREATE FUNCTION purchase_item_receipt_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'FIN_PURCHASE_ITEM_RECEIPT_IMMUTABLE'; END; $$;
CREATE TRIGGER purchase_item_receipt_no_update_delete BEFORE UPDATE OR DELETE ON "PurchaseItemReceipt" FOR EACH ROW EXECUTE FUNCTION purchase_item_receipt_immutable();
CREATE TRIGGER purchase_item_receipt_no_truncate BEFORE TRUNCATE ON "PurchaseItemReceipt" FOR EACH STATEMENT EXECUTE FUNCTION purchase_item_receipt_immutable();
CREATE FUNCTION purchase_item_receipt_period_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM assert_financial_period_open(NEW."businessDate"::timestamp); RETURN NEW; END; $$;
CREATE TRIGGER purchase_item_receipt_period_guard BEFORE INSERT ON "PurchaseItemReceipt" FOR EACH ROW EXECUTE FUNCTION purchase_item_receipt_period_guard();

CREATE FUNCTION purchase_item_receipt_reconcile() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record; ordered_q BIGINT; sum_q NUMERIC; sum_v NUMERIC; expected_status TEXT;
BEGIN
  SELECT "receiptAccountingStatus", "quantity", "itemStatus", "receivedQuantityMicros", "receivedValueKopecks"
    INTO r FROM "PurchaseRequestItem" WHERE id = NEW."purchaseRequestItemId";
  IF r IS NULL OR r."receiptAccountingStatus" <> 'ACTIVE' THEN RETURN NULL; END IF;
  SELECT COALESCE(SUM("quantityMicros"), 0), COALESCE(SUM("valueKopecks"), 0) INTO sum_q, sum_v
    FROM "PurchaseItemReceipt" WHERE "purchaseRequestItemId" = NEW."purchaseRequestItemId";
  ordered_q := round((r."quantity"::numeric) * 1000000)::bigint;
  IF sum_q > ordered_q THEN RAISE EXCEPTION 'FIN_PURCHASE_OVER_RECEIPT'; END IF;
  IF sum_q <> r."receivedQuantityMicros" OR sum_v <> r."receivedValueKopecks" THEN RAISE EXCEPTION 'FIN_PURCHASE_RECEIPT_TOTAL_MISMATCH'; END IF;
  expected_status := CASE WHEN sum_q = 0 THEN 'ordered' WHEN sum_q = ordered_q THEN 'received' ELSE 'partial' END;
  IF r."itemStatus" <> expected_status THEN RAISE EXCEPTION 'FIN_PURCHASE_RECEIPT_STATUS_MISMATCH'; END IF;
  RETURN NULL;
END; $$;
CREATE CONSTRAINT TRIGGER purchase_item_receipt_reconcile_insert AFTER INSERT ON "PurchaseItemReceipt" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION purchase_item_receipt_reconcile();
CREATE FUNCTION purchase_request_item_receipt_reconcile() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record; ordered_q BIGINT; sum_q NUMERIC; sum_v NUMERIC; expected_status TEXT;
BEGIN
  SELECT "receiptAccountingStatus", "quantity", "itemStatus", "receivedQuantityMicros", "receivedValueKopecks"
    INTO r FROM "PurchaseRequestItem" WHERE id = NEW.id;
  IF r IS NULL OR r."receiptAccountingStatus" <> 'ACTIVE' THEN RETURN NULL; END IF;
  SELECT COALESCE(SUM("quantityMicros"), 0), COALESCE(SUM("valueKopecks"), 0) INTO sum_q, sum_v
    FROM "PurchaseItemReceipt" WHERE "purchaseRequestItemId" = NEW.id;
  ordered_q := round((r."quantity"::numeric) * 1000000)::bigint;
  IF sum_q > ordered_q THEN RAISE EXCEPTION 'FIN_PURCHASE_OVER_RECEIPT'; END IF;
  IF sum_q <> r."receivedQuantityMicros" OR sum_v <> r."receivedValueKopecks" THEN RAISE EXCEPTION 'FIN_PURCHASE_RECEIPT_TOTAL_MISMATCH'; END IF;
  expected_status := CASE WHEN sum_q = 0 THEN 'ordered' WHEN sum_q = ordered_q THEN 'received' ELSE 'partial' END;
  IF r."itemStatus" <> expected_status THEN RAISE EXCEPTION 'FIN_PURCHASE_RECEIPT_STATUS_MISMATCH'; END IF;
  RETURN NULL;
END; $$;
CREATE CONSTRAINT TRIGGER purchase_request_item_receipt_reconcile_update AFTER INSERT OR UPDATE OF "receivedQuantityMicros", "receivedValueKopecks", "itemStatus", "receiptAccountingStatus", quantity ON "PurchaseRequestItem" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION purchase_request_item_receipt_reconcile();
