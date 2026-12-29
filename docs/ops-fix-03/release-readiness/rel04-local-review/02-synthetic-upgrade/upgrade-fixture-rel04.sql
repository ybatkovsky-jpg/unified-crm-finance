-- REL-04 synthetic historical fixture on main baseline (66 migrations). Synthetic only.
BEGIN;
DO $$
BEGIN
 IF current_database()<>'fin_dl_test_rel04_upgrade' OR (SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL)<>66 THEN
  RAISE EXCEPTION 'REL04 fixture requires exact isolated 66-migration baseline';
 END IF;
END $$;

-- users
INSERT INTO "User" (id,email,name,"passwordHash","updatedAt")
 SELECT 'rel04-user-manager','rel04-manager@pilot.test','Менеджер REL-04',"passwordHash",now() FROM "User" WHERE email='upgrade-admin@pilot.test';
INSERT INTO "User" (id,email,name,"passwordHash","updatedAt")
 SELECT 'rel04-user-accountant','rel04-accountant@pilot.test','Бухгалтер REL-04',"passwordHash",now() FROM "User" WHERE email='upgrade-admin@pilot.test';
INSERT INTO "User" (id,email,name,"passwordHash","updatedAt")
 SELECT 'rel04-user-supply','rel04-supply@pilot.test','Снабженец REL-04',"passwordHash",now() FROM "User" WHERE email='upgrade-admin@pilot.test';
INSERT INTO "UserRole" ("userId","roleId") SELECT 'rel04-user-manager',id FROM "Role" WHERE code='manager_designer';
INSERT INTO "UserRole" ("userId","roleId") SELECT 'rel04-user-accountant',id FROM "Role" WHERE code='accountant';
INSERT INTO "UserRole" ("userId","roleId") SELECT 'rel04-user-supply',id FROM "Role" WHERE code='supply';

-- contacts / counterparty
INSERT INTO "Contact" (id,type,"firstName","lastName",phone,email,"ownerId","updatedAt")
 VALUES ('rel04-contact-client','person','Синт','Клиент','+79000000001','rel04-client@invalid','rel04-user-manager',now());
INSERT INTO "Contact" (id,type,"companyName",inn,"ownerId","updatedAt")
 VALUES ('rel04-contact-legal','legal','ООО «Синт Заказчик»','7712345678','rel04-user-manager',now());
INSERT INTO "Counterparty" (id,name,type,types,inn,email,"updatedAt")
 VALUES ('rel04-supplier-1','ООО «Синт Поставщик»','supplier','["supplier"]'::jsonb,'7700000001','rel04-supplier@invalid',now());

-- categories picked from seeded
-- open deal / offer / contract / project
INSERT INTO "Deal" (id,number,title,"pipelineId","stageId","contactId","managerId",amount,"updatedAt")
 SELECT 'rel04-deal-open','REL04-OPEN','Синтетический открытый заказ',p.id,s.id,'rel04-contact-client','rel04-user-manager',500000,now()
 FROM "Pipeline" p JOIN "DealStage" s ON s."pipelineId"=p.id AND NOT s."isWonStage" AND NOT s."isLostStage" ORDER BY p.id,s."order" LIMIT 1;
INSERT INTO "CommercialOffer" (id,"dealId",number,title,amount,status,"updatedAt")
 VALUES ('rel04-offer-open','rel04-deal-open','REL04-OFFER-1','КП синтетическое',500000,'sent',now());
INSERT INTO "Contract" (id,number,"dealId","contactId",title,amount,status,"signedAt","updatedAt")
 VALUES ('rel04-contract-open','REL04-OPEN-C','rel04-deal-open','rel04-contact-client','Договор синтетический',500000,'signed','2026-12-01',now());
INSERT INTO "Project" (id,"externalNumber",name,"dealId","contractId","contactId","managerId",status,"contractAmount","marginTarget","updatedAt")
 VALUES ('rel04-project-open','REL04-OPEN','Синтетический открытый заказ','rel04-deal-open','rel04-contract-open','rel04-contact-client','rel04-user-manager','production',500000,0.52,now());
UPDATE "Deal" SET "contractId"='rel04-contract-open',"projectId"='rel04-project-open' WHERE id='rel04-deal-open';
INSERT INTO "ProjectStage" (id,"projectId",code,name,"order",status) VALUES
 ('rel04-stage-open-1','rel04-project-open','design','Дизайн',1,'completed'),
 ('rel04-stage-open-2','rel04-project-open','production','Производство',2,'in_progress');

-- open project payments + income transaction
INSERT INTO "Transaction" (id,"projectId","categoryId","createdBy",date,amount,type,description,status,"paymentMethod","paymentType","updatedAt")
 SELECT 'rel04-tx-income','rel04-project-open',c.id,'rel04-user-accountant','2026-12-10',200000,'income','Синтетическая предоплата','confirmed','bank','prepayment',now()
 FROM "Category" c WHERE c.type='income' ORDER BY c.id LIMIT 1;
INSERT INTO "ProjectPayment" (id,"projectId","paymentType","plannedPercent","plannedAmount","receivedAmount","paymentMethod","transactionId",status,"receivedAt","updatedAt") VALUES
 ('rel04-pay-open-1','rel04-project-open','prepayment',0.7,350000,200000,'bank','rel04-tx-income','partial','2026-12-10',now()),
 ('rel04-pay-open-2','rel04-project-open','final',0.3,150000,0,NULL,NULL,'planned',NULL,now());

-- BOM / procurement / invoice / warehouse / production / delivery / installation / bonus / budget
INSERT INTO "BOM" (id,"projectId",status,version,"updatedAt") VALUES ('rel04-bom-open','rel04-project-open','approved',1,now());
INSERT INTO "BOMItem" (id,"bomId","rowNumber",name,article,quantity,unit,price,"supplierId",status,"updatedAt") VALUES
 ('rel04-bom-item-1','rel04-bom-open',1,'Плита ЛДСП','REL04-BOARD',10,'шт',12000,'rel04-supplier-1','ordered',now()),
 ('rel04-bom-item-2','rel04-bom-open',2,'Кромка','REL04-EDGE',50,'м',1000,'rel04-supplier-1','pending',now());
INSERT INTO "PurchaseRequest" (id,number,"projectId","supplierId",status,"updatedAt") VALUES
 ('rel04-pr-open','REL04-PR-1','rel04-project-open','rel04-supplier-1','invoiced',now());
INSERT INTO "PurchaseRequestItem" (id,"requestId","bomItemId",quantity,"itemStatus",price) VALUES
 ('rel04-pr-item-1','rel04-pr-open','rel04-bom-item-1',10,'invoiced',12000);
INSERT INTO "Invoice" (id,number,"projectId","supplierId","purchaseRequestId","invoiceNumber","totalAmount",status,"receivedAt","updatedAt") VALUES
 ('rel04-invoice-open','REL04-INV-1','rel04-project-open','rel04-supplier-1','rel04-pr-open','S-001',120000,'received','2026-12-08',now());
INSERT INTO "WarehouseItem" (id,name,article,quantity,"reservedQty","availableQty","minQuantity",unit,"updatedAt") VALUES
 ('rel04-stock-board','Плита ЛДСП Синт','REL04-BOARD',25,0,25,5,'шт',now());
INSERT INTO "WarehouseTransaction" (id,"warehouseItemId","projectId","bomItemId","purchaseRequestItemId",type,quantity,"unitCost",notes) VALUES
 ('rel04-wh-tx-1','rel04-stock-board','rel04-project-open','rel04-bom-item-1','rel04-pr-item-1','in',25,12000,'Синтетический приход');
INSERT INTO "Production" (id,"projectId",title,status,"updatedAt") VALUES
 ('rel04-prod-open','rel04-project-open','Синтетический наряд','in_progress',now());
INSERT INTO "Delivery" (id,"projectId","supplierId",status,"deliveryType",cost,"actualDate","updatedAt") VALUES
 ('rel04-delivery-open','rel04-project-open','rel04-supplier-1','delivered','supplier_to_production',10000,'2026-12-12',now());
INSERT INTO "Installation" (id,"projectId",number,status,"plannedStartDate","actualEndDate",cost,"updatedAt") VALUES
 ('rel04-install-open','rel04-project-open',1,'in_progress','2026-12-18','2026-12-18',25000,now());
INSERT INTO "DesignerBonus" (id,"projectId","designerId",percent,amount,status,"updatedAt") VALUES
 ('rel04-bonus-open','rel04-project-open','rel04-user-manager',0.05,25000,'pending',now());
INSERT INTO "Budget" (id,"projectId","categoryId",amount,period,note,"updatedAt")
 SELECT 'rel04-budget-open','rel04-project-open',c.id,180000,'2026-12','Синтетический бюджет',now() FROM "Category" c WHERE c.type='expense' ORDER BY c.id LIMIT 1;

-- closed order
INSERT INTO "Deal" (id,number,title,"pipelineId","stageId","contactId","managerId",amount,"updatedAt","closedAt","actualCloseDate")
 SELECT 'rel04-deal-closed','REL04-CLOSED','Синтетический закрытый заказ',p.id,s.id,'rel04-contact-legal','rel04-user-manager',300000,now(),'2026-12-20','2026-12-20'
 FROM "Pipeline" p JOIN "DealStage" s ON s."pipelineId"=p.id AND s."isWonStage" ORDER BY s."order" LIMIT 1;
INSERT INTO "Contract" (id,number,"dealId","contactId",title,amount,status,"signedAt","updatedAt")
 VALUES ('rel04-contract-closed','REL04-CLOSED-C','rel04-deal-closed','rel04-contact-legal','Договор закрытый синтетический',300000,'signed','2026-11-01',now());
INSERT INTO "Project" (id,"externalNumber",name,"dealId","contractId","contactId","managerId",status,"contractAmount","completedAt","warrantyStartDate","warrantyEndDate","updatedAt")
 VALUES ('rel04-project-closed','REL04-CLOSED','Синтетический закрытый заказ','rel04-deal-closed','rel04-contract-closed','rel04-contact-legal','rel04-user-manager','closed',300000,'2026-12-20','2026-12-20','2028-12-20',now());
UPDATE "Deal" SET "contractId"='rel04-contract-closed',"projectId"='rel04-project-closed' WHERE id='rel04-deal-closed';
INSERT INTO "Transaction" (id,"projectId","categoryId","createdBy",date,amount,type,description,status,"paymentMethod","paymentType","updatedAt")
 SELECT 'rel04-tx-closed-income','rel04-project-closed',c.id,'rel04-user-accountant','2026-11-15',300000,'income','Синтетическая оплата закрытого заказа','confirmed','bank','final',now()
 FROM "Category" c WHERE c.type='income' ORDER BY c.id LIMIT 1;
INSERT INTO "Transaction" (id,"projectId","categoryId","createdBy",date,amount,type,description,status,"updatedAt")
 SELECT 'rel04-tx-closed-expense','rel04-project-closed',c.id,'rel04-user-accountant','2026-12-05',50000,'expense','Синтетические материалы закрытого заказа','confirmed',now()
 FROM "Category" c WHERE c.type='expense' ORDER BY c.id LIMIT 1;
INSERT INTO "ProjectPayment" (id,"projectId","paymentType","plannedPercent","plannedAmount","receivedAmount","paymentMethod","transactionId",status,"receivedAt","updatedAt") VALUES
 ('rel04-pay-closed','rel04-project-closed','final',1.0,300000,300000,'bank','rel04-tx-closed-income','paid','2026-11-15',now());
INSERT INTO "AcceptanceAct" (id,"projectId",number,status,"signerType","signedById","signedAt","signMethod","updatedAt") VALUES
 ('rel04-act-closed','rel04-project-closed',1,'signed','legal','rel04-user-manager','2026-12-20','paper',now());
INSERT INTO "DesignerBonus" (id,"projectId","designerId",percent,amount,status,"paidAt","updatedAt") VALUES
 ('rel04-bonus-closed','rel04-project-closed','rel04-user-manager',0.05,15000,'paid','2026-12-22',now());

-- tasks / notifications / cashflow plan
INSERT INTO "Task" (id,title,"projectId","dealId","createdBy","assigneeId",status,"dueDate","updatedAt") VALUES
 ('rel04-task-open','Синтетическая задача открытого заказа','rel04-project-open','rel04-deal-open','rel04-user-manager','rel04-user-manager','in_progress','2026-12-30',now()),
 ('rel04-task-closed','Синтетическая задача закрытого заказа','rel04-project-closed','rel04-deal-closed','rel04-user-manager','rel04-user-manager','done','2026-12-15',now());
INSERT INTO "Notification" (id,"userId",type,title,message,"dedupeKey")
 SELECT 'rel04-notification',id,'info','Синтетическое уведомление','Проверка обновления','rel04-notification' FROM "User" WHERE email='upgrade-admin@pilot.test';
INSERT INTO "CashFlowPayment" (id,date,amount,type,"projectId",description,status,"updatedAt") VALUES
 ('rel04-cash-open','2027-01-15',10000,'expense','rel04-project-open','Синтетический платёж по доставке','planned',now());
COMMIT;
