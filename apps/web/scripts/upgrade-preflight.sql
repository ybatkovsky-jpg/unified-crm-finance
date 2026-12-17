-- Additional read-only checks on the 22-migration baseline and upgraded clone.
BEGIN READ ONLY;
SELECT jsonb_build_object(
 'offer_duplicates',(SELECT count(*) FROM (SELECT "dealId",version FROM "CommercialOffer" GROUP BY "dealId",version HAVING count(*)>1)d),
 'task_occurrence_duplicates',(SELECT count(*) FROM (SELECT "templateId","plannedDate" FROM "Task" WHERE "templateId" IS NOT NULL AND "plannedDate" IS NOT NULL GROUP BY "templateId","plannedDate" HAVING count(*)>1)d),
 'notification_duplicates',(SELECT count(*) FROM (SELECT "userId","dedupeKey" FROM "Notification" WHERE NOT "isRead" AND "dedupeKey" IS NOT NULL GROUP BY "userId","dedupeKey" HAVING count(*)>1)d),
 'task_successor_duplicates',(SELECT count(*) FROM (SELECT "parentTaskId" FROM "Task" WHERE "parentTaskId" IS NOT NULL GROUP BY "parentTaskId" HAVING count(*)>1)d),
 'warehouse_balance_anomalies',(SELECT count(*) FROM "WarehouseItem" WHERE quantity<0 OR "reservedQty"<0 OR "availableQty"<0 OR abs(quantity-"reservedQty"-"availableQty")>0.000001)
);
ROLLBACK;
