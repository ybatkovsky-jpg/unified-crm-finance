-- Read-only financial diagnostics for the current FinanceCashDocument/credit schema.
-- The original financial-preflight.sql remains the pre-migration diagnostic.
-- Run with psql -X -qAt -v ON_ERROR_STOP=1 -f financial-preflight-v2.sql.
-- Output: one JSON object. No raw identifiers, personal data or bank details.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '120s';
SET LOCAL lock_timeout = '5s';

WITH
invoice_paid AS (
  SELECT "invoiceId",sum(amount) AS paid FROM (
    SELECT "invoiceId",amount FROM "Transaction"
    WHERE "invoiceId" IS NOT NULL AND type='expense' AND status='confirmed' AND "deletedAt" IS NULL
    UNION ALL
    SELECT "targetInvoiceId","amountKopecks"::numeric/100 FROM "FinanceCreditMovement"
    WHERE "targetType"='INVOICE' AND kind='OFFSET'
  ) coverage GROUP BY "invoiceId"
),
stage_receipts AS (
  SELECT "projectId","paymentType",sum(amount) AS received FROM (
    SELECT t."projectId",t."paymentType",t.amount-coalesce(c."originalKopecks",0)::numeric/100 AS amount
    FROM "Transaction" t
    LEFT JOIN "FinanceCashDocument" d ON d."transactionId"=t.id AND d.kind='CLIENT_RECEIPT'
    LEFT JOIN "FinanceCredit" c ON c."sourceCashDocumentId"=d.id AND c.kind='CLIENT_OVERPAYMENT'
    WHERE t."projectId" IS NOT NULL AND t."paymentType" IS NOT NULL AND t.type='income' AND t.status='confirmed' AND t."deletedAt" IS NULL
    UNION ALL
    SELECT p."projectId",p."paymentType",-r."amountKopecks"::numeric/100
    FROM "ProjectPaymentRefund" r JOIN "ProjectPayment" p ON p.id=r."targetPaymentId"
  ) receipts
  GROUP BY "projectId","paymentType"
),
stage_offsets AS (
  SELECT "targetPaymentId",sum(CASE WHEN kind='RELEASE' THEN -"amountKopecks" ELSE "amountKopecks" END)::numeric/100 AS amount
  FROM "FinanceCreditMovement"
  WHERE "targetType"='PAYMENT_STAGE' AND kind IN ('OFFSET','RELEASE')
  GROUP BY "targetPaymentId"
),
stage_totals AS (
  SELECT "projectId","paymentType",sum("receivedAmount") AS received,count(*) AS n
  FROM "ProjectPayment" GROUP BY "projectId","paymentType"
),
archived_projects AS (
  SELECT id FROM "Project" WHERE "deletedAt" IS NOT NULL
),
checks(code,severity,n) AS (
  SELECT 'calendar_duplicate_active_invoice','blocker',count(*) FROM (
    SELECT "invoiceId" FROM "CashFlowPayment" WHERE "invoiceId" IS NOT NULL AND status IN ('planned','scheduled') GROUP BY "invoiceId" HAVING count(*)>1
  ) d
  UNION ALL SELECT 'calendar_missing_or_mismatched_invoice','blocker',count(*) FROM "CashFlowPayment" c LEFT JOIN "Invoice" i ON c."invoiceId"=i.id
    WHERE c."invoiceId" IS NOT NULL AND (i.id IS NULL OR c.type<>'expense' OR c."projectId" IS DISTINCT FROM i."projectId" OR c."counterpartyId" IS DISTINCT FROM i."supplierId")
  UNION ALL SELECT 'calendar_amount_or_status_mismatch','blocker',count(*) FROM "CashFlowPayment" c JOIN "Invoice" i ON c."invoiceId"=i.id LEFT JOIN invoice_paid p ON p."invoiceId"=i.id
    WHERE (c.status IN ('planned','scheduled') AND (c.amount<>i."totalAmount"-coalesce(p.paid,0) OR i.status IN ('paid','cancelled') OR i."paidAt" IS NOT NULL))
       OR (c.status='paid' AND (coalesce(p.paid,0)<>i."totalAmount" OR c.amount<>i."totalAmount"))
  UNION ALL SELECT 'calendar_invalid_values','blocker',count(*) FROM "CashFlowPayment"
    WHERE amount<=0 OR type NOT IN ('income','expense') OR status NOT IN ('planned','scheduled','paid','cancelled')
  UNION ALL SELECT 'calendar_unlinked_paid','review',count(*) FROM "CashFlowPayment" WHERE "invoiceId" IS NULL AND status='paid'
  UNION ALL SELECT 'invoice_paid_mismatch','blocker',count(*) FROM "Invoice" i LEFT JOIN invoice_paid p ON p."invoiceId"=i.id
    WHERE ((i.status='paid' OR i."paidAt" IS NOT NULL) AND coalesce(p.paid,0)<>i."totalAmount") OR coalesce(p.paid,0)>i."totalAmount"
       OR (i."totalAmount">0 AND coalesce(p.paid,0)=i."totalAmount" AND i."paidAt" IS NULL)
  UNION ALL SELECT 'invoice_negative_total','blocker',count(*) FROM "Invoice" WHERE "totalAmount"<0
  UNION ALL SELECT 'invoice_transaction_binding','blocker',count(*) FROM "Transaction" t JOIN "Invoice" i ON t."invoiceId"=i.id
    WHERE t."deletedAt" IS NULL AND (t.type<>'expense' OR t."projectId" IS DISTINCT FROM i."projectId" OR t."counterpartyId" IS DISTINCT FROM i."supplierId")
  UNION ALL SELECT 'approval_orphan_payment','blocker',count(*) FROM "ApprovalRequest" a LEFT JOIN "Invoice" i ON i.id=a."entityId"
    WHERE a.type='payment' AND a.status IN ('pending','approved') AND i.id IS NULL
  UNION ALL SELECT 'approval_duplicate_active','blocker',count(*) FROM (
    SELECT "entityId" FROM "ApprovalRequest" WHERE type='payment' AND status IN ('pending','approved') GROUP BY "entityId" HAVING count(*)>1
  ) d
  UNION ALL SELECT 'approval_missing_decision_actor','blocker',count(*) FROM "ApprovalRequest"
    WHERE type='payment' AND status='approved' AND ("decidedBy" IS NULL OR "decidedAt" IS NULL)
  UNION ALL SELECT 'approval_legacy_fingerprint','review',count(*) FROM "ApprovalRequest"
    WHERE type='payment' AND status IN ('pending','approved') AND nullif(to_jsonb("ApprovalRequest")->>'paymentFingerprint','') IS NULL
  UNION ALL SELECT 'approval_amount_mismatch','blocker',count(*) FROM "ApprovalRequest" a JOIN "Invoice" i ON i.id=a."entityId"
    WHERE a.type='payment' AND a.status IN ('pending','approved') AND a.amount IS DISTINCT FROM i."totalAmount"
  UNION ALL SELECT 'budget_invalid_values','blocker',count(*) FROM "Budget"
    WHERE amount<0 OR period !~ '^[1-9][0-9]{3}(-Q[1-4]|-(0[1-9]|1[0-2]))?$'
  UNION ALL SELECT 'budget_duplicate_scope','blocker',count(*) FROM (
    SELECT "projectId","categoryId",period FROM "Budget" GROUP BY "projectId","categoryId",period HAVING count(*)>1
  ) d
  UNION ALL SELECT 'transaction_invalid_values','blocker',count(*) FROM "Transaction"
    WHERE "deletedAt" IS NULL AND (amount<=0 OR type NOT IN ('income','expense') OR status NOT IN ('pending','confirmed'))
  UNION ALL SELECT 'transaction_category_direction','blocker',count(*) FROM "Transaction" t JOIN "Category" c ON t."categoryId"=c.id
    WHERE t."deletedAt" IS NULL AND t.type<>c.type
  UNION ALL SELECT 'inactive_financial_category','review',count(*) FROM "Category" c WHERE NOT c."isActive" AND
    (EXISTS(SELECT 1 FROM "Transaction" t WHERE t."categoryId"=c.id AND t."deletedAt" IS NULL) OR EXISTS(SELECT 1 FROM "Budget" b WHERE b."categoryId"=c.id))
  UNION ALL SELECT 'category_parent_mismatch','blocker',count(*) FROM "Category" c JOIN "Category" p ON c."parentId"=p.id
    WHERE c.type<>p.type OR (c."isActive" AND NOT p."isActive")
  UNION ALL SELECT 'category_cycle','blocker',count(*) FROM (
    WITH RECURSIVE chain(root,id,parent,path,cycle) AS (
      SELECT id,id,"parentId",ARRAY[id],false FROM "Category"
      UNION ALL SELECT ch.root,c.id,c."parentId",ch.path||c.id,c.id=ANY(ch.path)
      FROM chain ch JOIN "Category" c ON ch.parent=c.id WHERE NOT ch.cycle
    ) SELECT DISTINCT root FROM chain WHERE cycle
  ) d
  UNION ALL SELECT 'archived_project_financial_links','blocker',count(*) FROM archived_projects p WHERE
    EXISTS(SELECT 1 FROM "Transaction" t WHERE t."projectId"=p.id)
    OR EXISTS(SELECT 1 FROM "Invoice" i WHERE i."projectId"=p.id)
    OR EXISTS(SELECT 1 FROM "Budget" b WHERE b."projectId"=p.id)
    OR EXISTS(SELECT 1 FROM "CashFlowPayment" c WHERE c."projectId"=p.id)
    OR EXISTS(SELECT 1 FROM "ProjectPayment" s WHERE s."projectId"=p.id)
    OR EXISTS(SELECT 1 FROM "DesignerBonus" d WHERE d."projectId"=p.id)
  UNION ALL SELECT 'stage_invalid_state','blocker',count(*) FROM "ProjectPayment" p LEFT JOIN stage_offsets o ON o."targetPaymentId"=p.id
    WHERE "plannedAmount"<0 OR "receivedAmount"<0 OR "plannedPercent"<0 OR "plannedPercent">1 OR status NOT IN ('planned','partial','paid')
      OR coalesce(o.amount,0)<0
      OR (status='paid' AND ("receivedAmount"+coalesce(o.amount,0)<"plannedAmount" OR "receivedAt" IS NULL))
      OR (status='partial' AND ("receivedAmount"+coalesce(o.amount,0)<=0 OR "receivedAmount"+coalesce(o.amount,0)>="plannedAmount"))
      OR (status='planned' AND "receivedAmount"+coalesce(o.amount,0)<>0)
  UNION ALL SELECT 'stage_receipts_mismatch','blocker',count(*) FROM stage_totals s FULL JOIN stage_receipts t ON s."projectId"=t."projectId" AND s."paymentType"=t."paymentType"
    WHERE coalesce(s.received,0)<>coalesce(t.received,0)
  UNION ALL SELECT 'stage_overpayment','review',count(*) FROM "ProjectPayment" WHERE "receivedAmount">"plannedAmount"
  UNION ALL SELECT 'stage_ambiguous_type','review',count(*) FROM stage_totals WHERE n>1
  UNION ALL SELECT 'designer_bonus_invalid','blocker',count(*) FROM "DesignerBonus"
    WHERE amount<0 OR NOT(percent>=0 AND percent<=1) OR status NOT IN ('pending','paid')
      OR (status='paid' AND "paidAt" IS NULL) OR (status='pending' AND "paidAt" IS NOT NULL) OR (status='paid' AND amount>0 AND "designerId" IS NULL)
  UNION ALL SELECT 'bank_matched_without_audit','review',count(*) FROM "BankTransaction" b WHERE b."matchingStatus"='matched' AND
    NOT EXISTS(SELECT 1 FROM "TransactionMatchingAudit" a WHERE a."bankTransactionId"=b.id AND a.method='operator_confirmation')
  UNION ALL SELECT 'transaction_duplicate_external_reference','blocker',count(*) FROM (
    SELECT source,"externalId" FROM "Transaction" WHERE "externalId" IS NOT NULL AND "deletedAt" IS NULL AND (source='import' OR "externalId" LIKE 'client-payment:%') GROUP BY source,"externalId" HAVING count(*)>1
  ) d
  UNION ALL SELECT 'stage_last_transaction_mismatch','blocker',count(*) FROM "ProjectPayment" s JOIN "Transaction" t ON s."transactionId"=t.id
    WHERE t."deletedAt" IS NOT NULL OR t.status<>'confirmed' OR t.type<>'income' OR t."projectId" IS DISTINCT FROM s."projectId" OR t."paymentType" IS DISTINCT FROM s."paymentType"
  UNION ALL SELECT 'transaction_legacy_no_create_audit','review',count(*) FROM "Transaction" t WHERE
    NOT EXISTS(SELECT 1 FROM "AuditLog" a WHERE a."entityType"='transaction' AND a."entityId"=t.id AND a.action='create')
)
SELECT jsonb_build_object(
 'schema_version',2,
 'blocker_findings',coalesce(sum(n) FILTER(WHERE severity='blocker'),0),
 'review_findings',coalesce(sum(n) FILTER(WHERE severity='review'),0),
 'checks',jsonb_agg(jsonb_build_object('code',code,'severity',severity,'count',n) ORDER BY code)
) FROM checks;
ROLLBACK;
