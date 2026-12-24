BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT current_database(), status, count(*) FROM "Production" WHERE "deletedAt" IS NULL GROUP BY status ORDER BY status;
WITH required(code) AS (VALUES ('ZAKAZ_MATERIALOV'),('POSTUPLENIE'),('RASKROY'),('POLIROVKA'),('KONTROL_KACHESTVA'),('UPAKOVKA')),
audit AS (
 SELECT p.id,p.status,p.progress,p."actualEndDate",
 count(*) FILTER(WHERE s.id IS NULL) AS missing,
 count(*) FILTER(WHERE s.status IS DISTINCT FROM 'completed' OR s."completedAt" IS NULL) AS unfinished
 FROM "Production" p CROSS JOIN required r LEFT JOIN "ProductionStage" s
 ON s."productionId"=p.id AND s.code=r.code
 WHERE p."deletedAt" IS NULL GROUP BY p.id
)
SELECT * FROM audit WHERE missing>0 OR status NOT IN ('planning','active','paused','completed','cancelled')
 OR (status='completed' AND (unfinished>0 OR progress<>100 OR "actualEndDate" IS NULL))
 OR (status<>'completed' AND progress>=100)
ORDER BY id;
ROLLBACK;
