-- Financial evidence must not be deleted or detached by parent deletion.
ALTER TABLE "Invoice" DROP CONSTRAINT "Invoice_projectId_fkey";
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Budget" DROP CONSTRAINT "Budget_projectId_fkey";
ALTER TABLE "Budget" ADD CONSTRAINT "Budget_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProjectPayment" DROP CONSTRAINT "ProjectPayment_projectId_fkey";
ALTER TABLE "ProjectPayment" ADD CONSTRAINT "ProjectPayment_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CashFlowPayment" DROP CONSTRAINT "CashFlowPayment_projectId_fkey";
ALTER TABLE "CashFlowPayment" ADD CONSTRAINT "CashFlowPayment_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Transaction" DROP CONSTRAINT "Transaction_projectId_fkey";
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PurchaseRequest" DROP CONSTRAINT "PurchaseRequest_projectId_fkey";
ALTER TABLE "PurchaseRequest" ADD CONSTRAINT "PurchaseRequest_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AcceptanceAct" DROP CONSTRAINT "AcceptanceAct_projectId_fkey";
ALTER TABLE "AcceptanceAct" ADD CONSTRAINT "AcceptanceAct_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DesignerBonus" DROP CONSTRAINT "DesignerBonus_projectId_fkey";
ALTER TABLE "DesignerBonus" ADD CONSTRAINT "DesignerBonus_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ChangeOrder" DROP CONSTRAINT "ChangeOrder_projectId_fkey";
ALTER TABLE "ChangeOrder" ADD CONSTRAINT "ChangeOrder_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WarehouseTransaction" DROP CONSTRAINT "WarehouseTransaction_projectId_fkey";
ALTER TABLE "WarehouseTransaction" ADD CONSTRAINT "WarehouseTransaction_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Transaction" DROP CONSTRAINT "Transaction_invoiceId_fkey";
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Invoice" DROP CONSTRAINT "Invoice_purchaseRequestId_fkey";
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_purchaseRequestId_fkey" FOREIGN KEY ("purchaseRequestId") REFERENCES "PurchaseRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceItem" DROP CONSTRAINT "InvoiceItem_bomItemId_fkey";
ALTER TABLE "InvoiceItem" ADD CONSTRAINT "InvoiceItem_bomItemId_fkey" FOREIGN KEY ("bomItemId") REFERENCES "BOMItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WarehouseTransaction" DROP CONSTRAINT "WarehouseTransaction_bomItemId_fkey";
ALTER TABLE "WarehouseTransaction" ADD CONSTRAINT "WarehouseTransaction_bomItemId_fkey" FOREIGN KEY ("bomItemId") REFERENCES "BOMItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WarehouseTransaction" DROP CONSTRAINT "WarehouseTransaction_warehouseItemId_fkey";
ALTER TABLE "WarehouseTransaction" ADD CONSTRAINT "WarehouseTransaction_warehouseItemId_fkey" FOREIGN KEY ("warehouseItemId") REFERENCES "WarehouseItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TransactionMatchingAudit" DROP CONSTRAINT "TransactionMatchingAudit_invoiceId_fkey";
ALTER TABLE "TransactionMatchingAudit" ADD CONSTRAINT "TransactionMatchingAudit_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProjectPayment" DROP CONSTRAINT "ProjectPayment_transactionId_fkey";
ALTER TABLE "ProjectPayment" ADD CONSTRAINT "ProjectPayment_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "BankTransaction" DROP CONSTRAINT "BankTransaction_statementId_fkey";
ALTER TABLE "BankTransaction" ADD CONSTRAINT "BankTransaction_statementId_fkey" FOREIGN KEY ("statementId") REFERENCES "BankStatement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TransactionMatchingAudit" DROP CONSTRAINT "TransactionMatchingAudit_bankTransactionId_fkey";
ALTER TABLE "TransactionMatchingAudit" ADD CONSTRAINT "TransactionMatchingAudit_bankTransactionId_fkey" FOREIGN KEY ("bankTransactionId") REFERENCES "BankTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Invoice" DROP CONSTRAINT "Invoice_rawFileId_fkey";
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_rawFileId_fkey" FOREIGN KEY ("rawFileId") REFERENCES "FileEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Invoice" DROP CONSTRAINT "Invoice_sourceFileId_fkey";
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_sourceFileId_fkey" FOREIGN KEY ("sourceFileId") REFERENCES "FileEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "BankStatement" DROP CONSTRAINT "BankStatement_sourceFileId_fkey";
ALTER TABLE "BankStatement" ADD CONSTRAINT "BankStatement_sourceFileId_fkey" FOREIGN KEY ("sourceFileId") REFERENCES "FileEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AcceptanceAct" DROP CONSTRAINT "AcceptanceAct_actFileId_fkey";
ALTER TABLE "AcceptanceAct" ADD CONSTRAINT "AcceptanceAct_actFileId_fkey" FOREIGN KEY ("actFileId") REFERENCES "FileEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Contract" DROP CONSTRAINT "Contract_signedFileId_fkey";
ALTER TABLE "Contract" ADD CONSTRAINT "Contract_signedFileId_fkey" FOREIGN KEY ("signedFileId") REFERENCES "FileEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Delivery" DROP CONSTRAINT "Delivery_invoiceId_fkey";
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ChangeOrder" DROP CONSTRAINT "ChangeOrder_contractId_fkey";
ALTER TABLE "ChangeOrder" ADD CONSTRAINT "ChangeOrder_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Transaction" DROP CONSTRAINT "Transaction_counterpartyId_fkey";
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_counterpartyId_fkey" FOREIGN KEY ("counterpartyId") REFERENCES "Counterparty"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CashFlowPayment" DROP CONSTRAINT "CashFlowPayment_counterpartyId_fkey";
ALTER TABLE "CashFlowPayment" ADD CONSTRAINT "CashFlowPayment_counterpartyId_fkey" FOREIGN KEY ("counterpartyId") REFERENCES "Counterparty"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Preserve the ability to delete truly empty draft projects. A project with any
-- financial record, including planned payments, must be retained for review.
CREATE FUNCTION protect_project_financial_retention() RETURNS trigger AS $$
BEGIN
  IF OLD."deletedAt" IS NULL AND NEW."deletedAt" IS NOT NULL AND (
    EXISTS (SELECT 1 FROM "Invoice" WHERE "projectId" = OLD."id")
    OR EXISTS (SELECT 1 FROM "Budget" WHERE "projectId" = OLD."id")
    OR EXISTS (SELECT 1 FROM "ProjectPayment" WHERE "projectId" = OLD."id")
    OR EXISTS (SELECT 1 FROM "CashFlowPayment" WHERE "projectId" = OLD."id")
    OR EXISTS (SELECT 1 FROM "Transaction" WHERE "projectId" = OLD."id")
    OR EXISTS (SELECT 1 FROM "PurchaseRequest" WHERE "projectId" = OLD."id")
    OR EXISTS (SELECT 1 FROM "AcceptanceAct" WHERE "projectId" = OLD."id")
    OR EXISTS (SELECT 1 FROM "DesignerBonus" WHERE "projectId" = OLD."id")
    OR EXISTS (SELECT 1 FROM "ChangeOrder" WHERE "projectId" = OLD."id")
    OR EXISTS (SELECT 1 FROM "WarehouseTransaction" WHERE "projectId" = OLD."id")
  ) THEN
    RAISE EXCEPTION 'financial_retention: project has financial records' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER project_financial_retention BEFORE UPDATE OF "deletedAt" ON "Project"
FOR EACH ROW EXECUTE FUNCTION protect_project_financial_retention();

-- Serialize a new financial association with project archiving.
CREATE FUNCTION require_active_financial_project() RETURNS trigger AS $$
DECLARE archived_at TIMESTAMP;
BEGIN
  IF NEW."projectId" IS NULL THEN RETURN NEW; END IF;
  SELECT "deletedAt" INTO archived_at FROM "Project" WHERE "id" = NEW."projectId" FOR SHARE;
  IF NOT FOUND OR archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'financial_retention: project is missing or archived' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER active_financial_project BEFORE INSERT OR UPDATE OF "projectId" ON "Invoice"
FOR EACH ROW EXECUTE FUNCTION require_active_financial_project();
CREATE TRIGGER active_financial_project BEFORE INSERT OR UPDATE OF "projectId" ON "Budget"
FOR EACH ROW EXECUTE FUNCTION require_active_financial_project();
CREATE TRIGGER active_financial_project BEFORE INSERT OR UPDATE OF "projectId" ON "ProjectPayment"
FOR EACH ROW EXECUTE FUNCTION require_active_financial_project();
CREATE TRIGGER active_financial_project BEFORE INSERT OR UPDATE OF "projectId" ON "CashFlowPayment"
FOR EACH ROW EXECUTE FUNCTION require_active_financial_project();
CREATE TRIGGER active_financial_project BEFORE INSERT OR UPDATE OF "projectId" ON "Transaction"
FOR EACH ROW EXECUTE FUNCTION require_active_financial_project();
CREATE TRIGGER active_financial_project BEFORE INSERT OR UPDATE OF "projectId" ON "PurchaseRequest"
FOR EACH ROW EXECUTE FUNCTION require_active_financial_project();
CREATE TRIGGER active_financial_project BEFORE INSERT OR UPDATE OF "projectId" ON "AcceptanceAct"
FOR EACH ROW EXECUTE FUNCTION require_active_financial_project();
CREATE TRIGGER active_financial_project BEFORE INSERT OR UPDATE OF "projectId" ON "DesignerBonus"
FOR EACH ROW EXECUTE FUNCTION require_active_financial_project();
CREATE TRIGGER active_financial_project BEFORE INSERT OR UPDATE OF "projectId" ON "ChangeOrder"
FOR EACH ROW EXECUTE FUNCTION require_active_financial_project();
CREATE TRIGGER active_financial_project BEFORE INSERT OR UPDATE OF "projectId" ON "WarehouseTransaction"
FOR EACH ROW EXECUTE FUNCTION require_active_financial_project();

-- The approval relationship is polymorphic, not a foreign key. Protect the
-- invoice even if a direct SQL/Prisma delete bypasses the repository.
CREATE FUNCTION protect_invoice_approval_history() RETURNS trigger AS $$
BEGIN
  IF OLD."status" = 'approved' OR OLD."paidAt" IS NOT NULL OR
     EXISTS (SELECT 1 FROM "ApprovalRequest" WHERE "type" = 'payment' AND "entityId" = OLD."id") OR
     EXISTS (SELECT 1 FROM "CashFlowPayment" WHERE "invoiceId" = OLD."id")
  THEN
    RAISE EXCEPTION 'financial_retention: invoice has approval or payment history' USING ERRCODE = '23503';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER invoice_approval_retention BEFORE DELETE ON "Invoice"
FOR EACH ROW EXECUTE FUNCTION protect_invoice_approval_history();
