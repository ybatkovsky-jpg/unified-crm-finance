-- FIN-C.5.4 R05: supplier advance OFFSET settles invoice obligation without cash.
-- CashFlowPayment plan amount/paid state must reflect direct cash PLUS applied advances.
CREATE OR REPLACE FUNCTION protect_cashflow_plan() RETURNS trigger AS $$
DECLARE inv RECORD; actual NUMERIC; offset_amount NUMERIC;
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
    SELECT COALESCE(SUM("amountKopecks"),0)::numeric / 100 INTO offset_amount FROM "FinanceCreditMovement" WHERE "targetInvoiceId" = NEW."invoiceId" AND "targetType"='INVOICE' AND kind='OFFSET';
    actual := actual + COALESCE(offset_amount,0);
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
