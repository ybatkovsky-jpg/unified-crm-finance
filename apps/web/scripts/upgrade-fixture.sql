-- Synthetic CI only. No production IDs, credentials or externally deliverable addresses.
BEGIN;
DO $$
BEGIN
 IF current_database()<>'crm_upgrade_ci' OR (SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL)<>22 THEN
  RAISE EXCEPTION 'upgrade fixture requires exact isolated legacy schema';
 END IF;
END $$;
INSERT INTO "Category" (id,name,type,"updatedAt") VALUES ('upgrade-ci-expense','Synthetic expense','expense',now());
INSERT INTO "Contact" (id,type,"firstName","lastName","ownerId","updatedAt")
 SELECT 'upgrade-ci-contact','person','Synthetic','Upgrade',id,now() FROM "User" WHERE email='upgrade-admin@pilot.test';
INSERT INTO "Deal" (id,number,title,"pipelineId","stageId","contactId","managerId",amount,"updatedAt")
 SELECT 'upgrade-ci-deal','UPGRADE-CI-DEAL','Synthetic deal',p.id,s.id,'upgrade-ci-contact',u.id,1000,now()
 FROM "Pipeline" p JOIN "DealStage" s ON s."pipelineId"=p.id CROSS JOIN "User" u WHERE u.email='upgrade-admin@pilot.test' ORDER BY p.id,s.id LIMIT 1;
INSERT INTO "CommercialOffer" (id,"dealId",number,title,amount,version,"updatedAt")
 VALUES ('upgrade-ci-offer','upgrade-ci-deal','UPGRADE-CI-OFFER','Synthetic offer',1000,1,now());
INSERT INTO "Project" (id,"externalNumber",name,"dealId","contactId","managerId",status,"contractAmount","updatedAt")
 SELECT 'upgrade-ci-project','UPGRADE-CI-PROJECT','Synthetic project','upgrade-ci-deal','upgrade-ci-contact',id,'active',1000,now() FROM "User" WHERE email='upgrade-admin@pilot.test';
INSERT INTO "Transaction" (id,"projectId","categoryId","createdBy",date,amount,type,description,status,"updatedAt")
 SELECT 'upgrade-ci-tx','upgrade-ci-project','upgrade-ci-expense',id,'2026-01-15',12.34,'expense','Synthetic historical expense','confirmed',now() FROM "User" WHERE email='upgrade-admin@pilot.test';
INSERT INTO "CashFlowPayment" (id,date,amount,type,"projectId",status,"updatedAt")
 VALUES ('upgrade-ci-cash','2026-01-16',56.78,'expense','upgrade-ci-project','planned',now());
INSERT INTO "WarehouseItem" (id,name,article,quantity,"reservedQty","availableQty","updatedAt")
 VALUES ('upgrade-ci-stock','Synthetic stock','UPGRADE-CI',12.5,0,12.5,now());
INSERT INTO "Task" (id,title,"projectId","createdBy","updatedAt")
 SELECT 'upgrade-ci-task','Synthetic task','upgrade-ci-project',id,now() FROM "User" WHERE email='upgrade-admin@pilot.test';
INSERT INTO "Notification" (id,"userId",type,title,message,"dedupeKey")
 SELECT 'upgrade-ci-notification',id,'info','Synthetic','Synthetic','upgrade-ci-notification' FROM "User" WHERE email='upgrade-admin@pilot.test';
COMMIT;
