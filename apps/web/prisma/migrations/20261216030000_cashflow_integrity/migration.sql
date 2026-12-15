-- Prevent concurrent duplicate invoice plans, including direct application writes.
-- Existing duplicates intentionally stop migration rather than delete financial history.
CREATE UNIQUE INDEX "cashflow_one_active_invoice_plan"
  ON "CashFlowPayment" ("invoiceId") WHERE "invoiceId" IS NOT NULL AND "status" IN ('planned','scheduled');

-- NOT VALID retains historical rows for explicit remediation; new writes are checked.
ALTER TABLE "CashFlowPayment" ADD CONSTRAINT "cashflow_valid_amount" CHECK ("amount" > 0) NOT VALID;
ALTER TABLE "CashFlowPayment" ADD CONSTRAINT "cashflow_valid_type" CHECK ("type" IN ('income','expense')) NOT VALID;
ALTER TABLE "CashFlowPayment" ADD CONSTRAINT "cashflow_valid_status" CHECK ("status" IN ('planned','scheduled','paid','cancelled')) NOT VALID;

CREATE FUNCTION protect_cashflow_plan() RETURNS trigger AS $$
DECLARE inv RECORD; actual NUMERIC;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."invoiceId" IS NOT NULL OR OLD."status" <> 'planned' THEN
      RAISE EXCEPTION 'cashflow: protected plan' USING ERRCODE = '23503';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD."status" IN ('paid','cancelled') THEN
      RAISE EXCEPTION 'cashflow: immutable terminal plan' USING ERRCODE = '23503';
    END IF;
    IF ROW(NEW."projectId",NEW."counterpartyId",NEW."invoiceId",NEW."type") IS DISTINCT FROM
       ROW(OLD."projectId",OLD."counterpartyId",OLD."invoiceId",OLD."type") THEN
      RAISE EXCEPTION 'cashflow: immutable scope' USING ERRCODE = '23503';
    END IF;
  END IF;
  IF NEW."invoiceId" IS NOT NULL AND NEW."status" <> 'cancelled' THEN
    SELECT "projectId","supplierId","totalAmount" INTO inv FROM "Invoice" WHERE "id" = NEW."invoiceId" FOR UPDATE;
    IF NOT FOUND OR NEW."projectId" IS DISTINCT FROM inv."projectId" OR NEW."counterpartyId" IS DISTINCT FROM inv."supplierId" OR NEW."type" <> 'expense' THEN
      RAISE EXCEPTION 'cashflow: invalid invoice binding' USING ERRCODE = '23503';
    END IF;
    SELECT COALESCE(SUM("amount"),0) INTO actual FROM "Transaction" WHERE "invoiceId" = NEW."invoiceId" AND "type"='expense' AND "status"='confirmed' AND "deletedAt" IS NULL;
    IF NEW."status" = 'paid' THEN
      IF actual <> inv."totalAmount" OR actual <= 0 OR NEW."amount" <> actual THEN
        RAISE EXCEPTION 'cashflow: payment has no matching fact' USING ERRCODE = '23503';
      END IF;
    ELSIF NEW."amount" <> inv."totalAmount" - actual THEN
      RAISE EXCEPTION 'cashflow: incorrect outstanding balance' USING ERRCODE = '23503';
    END IF;
  ELSIF NEW."status" = 'paid' THEN
    RAISE EXCEPTION 'cashflow: payment has no linked invoice fact' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER cashflow_integrity BEFORE INSERT OR UPDATE OR DELETE ON "CashFlowPayment"
FOR EACH ROW EXECUTE FUNCTION protect_cashflow_plan();
