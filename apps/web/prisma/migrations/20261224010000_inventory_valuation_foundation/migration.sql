-- FIN-B.1 inventory valuation foundation. WIP: application service and full deferred sum triggers land separately.
CREATE TYPE "InventoryValuationStatus" AS ENUM ('UNINITIALIZED', 'ACTIVE');
CREATE TYPE "InventoryValuationKind" AS ENUM ('OPENING', 'RECEIPT', 'ISSUE');

CREATE TABLE "InventoryValuation" (
  "id" TEXT NOT NULL,
  "warehouseItemId" TEXT NOT NULL,
  "quantityMicros" BIGINT NOT NULL,
  "valueKopecks" BIGINT NOT NULL,
  "status" "InventoryValuationStatus" NOT NULL DEFAULT 'UNINITIALIZED',
  "activatedAt" TIMESTAMPTZ(6),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "InventoryValuation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "InventoryValuation_quantity_nonnegative" CHECK ("quantityMicros" >= 0),
  CONSTRAINT "InventoryValuation_value_nonnegative" CHECK ("valueKopecks" >= 0),
  CONSTRAINT "InventoryValuation_zero_quantity_zero_value" CHECK ("quantityMicros" <> 0 OR "valueKopecks" = 0)
);
CREATE UNIQUE INDEX "InventoryValuation_warehouseItemId_key" ON "InventoryValuation"("warehouseItemId");
ALTER TABLE "InventoryValuation" ADD CONSTRAINT "InventoryValuation_warehouseItemId_fkey" FOREIGN KEY ("warehouseItemId") REFERENCES "WarehouseItem"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "InventoryValuationLedger" (
  "id" TEXT NOT NULL,
  "valuationId" TEXT NOT NULL,
  "warehouseTransactionId" TEXT,
  "kind" "InventoryValuationKind" NOT NULL,
  "quantityDeltaMicros" BIGINT NOT NULL,
  "valueDeltaKopecks" BIGINT NOT NULL,
  "quantityAfterMicros" BIGINT NOT NULL,
  "valueAfterKopecks" BIGINT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "sourceEntryId" TEXT,
  "commandKey" TEXT NOT NULL,
  "entryKey" TEXT NOT NULL,
  "businessDate" DATE NOT NULL,
  "periodKey" CHAR(7) NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "InventoryValuationLedger_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "InventoryValuationLedger_after_nonnegative" CHECK ("quantityAfterMicros" >= 0 AND "valueAfterKopecks" >= 0),
  CONSTRAINT "InventoryValuationLedger_zero_quantity_zero_value" CHECK ("quantityAfterMicros" <> 0 OR "valueAfterKopecks" = 0),
  CONSTRAINT "InventoryValuationLedger_kind_sign" CHECK (
    ("kind" IN ('OPENING','RECEIPT') AND "quantityDeltaMicros" > 0 AND "valueDeltaKopecks" >= 0)
    OR ("kind" = 'ISSUE' AND "quantityDeltaMicros" < 0 AND "valueDeltaKopecks" <= 0)
  ),
  CONSTRAINT "InventoryValuationLedger_periodKey_format" CHECK ("periodKey" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
CREATE UNIQUE INDEX "InventoryValuationLedger_warehouseTransactionId_key" ON "InventoryValuationLedger"("warehouseTransactionId");
CREATE UNIQUE INDEX "InventoryValuationLedger_entryKey_key" ON "InventoryValuationLedger"("entryKey");
CREATE UNIQUE INDEX "InventoryValuationLedger_valuationId_sequence_key" ON "InventoryValuationLedger"("valuationId", "sequence");
CREATE INDEX "InventoryValuationLedger_commandKey_idx" ON "InventoryValuationLedger"("commandKey");
CREATE INDEX "InventoryValuationLedger_periodKey_idx" ON "InventoryValuationLedger"("periodKey");
ALTER TABLE "InventoryValuationLedger" ADD CONSTRAINT "InventoryValuationLedger_valuationId_fkey" FOREIGN KEY ("valuationId") REFERENCES "InventoryValuation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "InventoryValuationLedger" ADD CONSTRAINT "InventoryValuationLedger_commandKey_fkey" FOREIGN KEY ("commandKey") REFERENCES "FinancialCommand"("idempotencyKey") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE FUNCTION inventory_valuation_ledger_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'FIN_INVENTORY_VALUATION_LEDGER_IMMUTABLE'; END; $$;
CREATE TRIGGER inventory_valuation_ledger_append_only BEFORE UPDATE OR DELETE ON "InventoryValuationLedger" FOR EACH ROW EXECUTE FUNCTION inventory_valuation_ledger_immutable();

CREATE FUNCTION inventory_valuation_ledger_period_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM assert_financial_period_open(NEW."businessDate"::timestamp); RETURN NEW; END; $$;
CREATE TRIGGER inventory_valuation_ledger_period_guard BEFORE INSERT ON "InventoryValuationLedger" FOR EACH ROW EXECUTE FUNCTION inventory_valuation_ledger_period_guard();
