
SELECT json_build_object(
 'users',(SELECT count(*) FROM "User"), 'contacts',(SELECT count(*) FROM "Contact"), 'counterparties',(SELECT count(*) FROM "Counterparty"),
 'deals',(SELECT count(*) FROM "Deal"), 'offers',(SELECT count(*) FROM "CommercialOffer"), 'contracts',(SELECT count(*) FROM "Contract"),
 'projects',(SELECT count(*) FROM "Project"), 'projectStages',(SELECT count(*) FROM "ProjectStage"), 'projectPayments',(SELECT count(*) FROM "ProjectPayment"),
 'paymentsReceivedTotal',(SELECT coalesce(sum("receivedAmount"),0)::text FROM "ProjectPayment"), 'transactions',(SELECT count(*) FROM "Transaction"),
 'transactionIncomeTotal',(SELECT coalesce(sum(amount),0)::text FROM "Transaction" WHERE type='income'), 'transactionExpenseTotal',(SELECT coalesce(sum(amount),0)::text FROM "Transaction" WHERE type='expense'),
 'bom',(SELECT count(*) FROM "BOM"), 'bomItems',(SELECT count(*) FROM "BOMItem"), 'purchaseRequests',(SELECT count(*) FROM "PurchaseRequest"), 'purchaseRequestItems',(SELECT count(*) FROM "PurchaseRequestItem"),
 'invoices',(SELECT count(*) FROM "Invoice"), 'invoiceTotal',(SELECT coalesce(sum("totalAmount"),0)::text FROM "Invoice"),
 'warehouseItems',(SELECT count(*) FROM "WarehouseItem"), 'warehouseQuantity',(SELECT coalesce(sum(quantity),0)::text FROM "WarehouseItem"),
 'warehouseTransactions',(SELECT count(*) FROM "WarehouseTransaction"), 'production',(SELECT count(*) FROM "Production"), 'deliveries',(SELECT count(*) FROM "Delivery"),
 'installations',(SELECT count(*) FROM "Installation"), 'designerBonuses',(SELECT count(*) FROM "DesignerBonus"), 'budgets',(SELECT count(*) FROM "Budget"),
 'acceptanceActs',(SELECT count(*) FROM "AcceptanceAct"), 'signedActs',(SELECT count(*) FROM "AcceptanceAct" WHERE status='signed'),
 'tasks',(SELECT count(*) FROM "Task"), 'notifications',(SELECT count(*) FROM "Notification"), 'cashflow',(SELECT count(*) FROM "CashFlowPayment"),
 'closedProjects',(SELECT count(*) FROM "Project" WHERE status='closed'),
 'dealOpenProject',(SELECT "projectId" FROM "Deal" WHERE id='rel04-deal-open'), 'paymentTxId',(SELECT "transactionId" FROM "ProjectPayment" WHERE id='rel04-pay-open-1'),
 'warehouseItemId',(SELECT id FROM "WarehouseItem" WHERE id='rel04-stock-board'), 'taskIds',(SELECT json_agg(id ORDER BY id) FROM "Task" WHERE id LIKE 'rel04-%')
)::text;