-- Post-cutover security and provenance diagnostics. Run alongside v2 balance checks.
-- No identifiers or private authorization material are returned.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '120s';
SET LOCAL lock_timeout = '5s';
WITH cutover AS (
  SELECT * FROM crm_finance_guard.receipt_cutover WHERE singleton
), checks AS (
  SELECT 'receipt_cutover_not_active' AS code,'blocker' AS severity,
    CASE WHEN EXISTS(SELECT 1 FROM cutover) THEN 0 ELSE 1 END::bigint AS n
  UNION ALL SELECT 'receipt_stage_missing_boundary','blocker',count(*)
    FROM "ProjectPayment" p LEFT JOIN crm_finance_guard.received_boundary b ON b.stage_id=p.id
    WHERE EXISTS(SELECT 1 FROM cutover) AND b.stage_id IS NULL
  UNION ALL SELECT 'receipt_stage_provenance_mismatch','blocker',count(*)
    FROM crm_finance_guard.stage_received_integrity WHERE NOT reconciled
  UNION ALL SELECT 'receipt_stage_historical_opening','review',count(*)
    FROM crm_finance_guard.stage_received_integrity WHERE historical_unverified
  UNION ALL SELECT 'refund_document_historical_provenance','review',count(*)
    FROM crm_finance_guard.refund_document_integrity WHERE historical_unverified
  UNION ALL SELECT 'receipt_document_missing_provenance','blocker',count(*)
    FROM "FinanceCashDocument" d CROSS JOIN cutover c
    LEFT JOIN crm_finance_guard.receipt_application a ON a.cash_document_id=d.id
    WHERE d.kind='CLIENT_RECEIPT' AND d."createdAt">=c.activated_at AND a.cutover_version IS NULL
  UNION ALL SELECT 'refund_document_missing_provenance','blocker',count(*)
    FROM "FinanceCashDocument" d CROSS JOIN cutover c
    LEFT JOIN crm_finance_guard.refund_application a ON a.cash_document_id=d.id
    WHERE d.kind='CLIENT_REFUND' AND d."createdAt">=c.activated_at AND a.cutover_version IS NULL
  UNION ALL SELECT 'receipt_runtime_effective_privileges','blocker',count(*) FROM (VALUES
    (has_column_privilege('crm_finance_runtime','"ProjectPayment"','receivedAmount','UPDATE')),
    (has_column_privilege('crm_finance_runtime','"ProjectPayment"','receivedAmount','INSERT')),
    (has_column_privilege('crm_finance_runtime','"ProjectPayment"','transactionId','UPDATE')),
    (has_table_privilege('crm_finance_runtime','"ProjectPayment"','DELETE')),
    (has_table_privilege('crm_finance_runtime','"ProjectPaymentRefund"','INSERT,UPDATE,DELETE,TRUNCATE')),
    (has_table_privilege('crm_finance_runtime','"ProjectPaymentReceivedJournal"','INSERT,UPDATE,DELETE,TRUNCATE')),
    (has_table_privilege('crm_finance_runtime','crm_finance_guard.auth_keyver','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')),
    (has_table_privilege('crm_finance_runtime','crm_finance_guard.operation_grant','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')),
    (has_table_privilege('crm_finance_runtime','crm_finance_guard.receipt_application','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')),
    (has_table_privilege('crm_finance_runtime','crm_finance_guard.refund_application','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')),
    (has_function_privilege('crm_finance_runtime','crm_finance_guard.verify_payload(text,text)','EXECUTE')),
    (has_function_privilege('crm_finance_runtime','crm_finance_guard.register_grant(text,text)','EXECUTE')),
    (has_column_privilege('crm_finance_runtime','"User"','passwordHash','SELECT')),
    (has_column_privilege('crm_finance_runtime','"RefreshToken"','token','INSERT')),
    (has_schema_privilege('crm_finance_runtime','public','CREATE')),
    (pg_has_role('crm_finance_runtime','crm_payment_receipt_guard','MEMBER')),
    (pg_has_role('crm_finance_runtime','crm_trusted_session_issuer','MEMBER')),
    (pg_has_role('crm_finance_runtime','crm_finance_auth_broker','MEMBER'))
  ) forbidden(allowed) WHERE allowed
)
SELECT jsonb_build_object('schema_version',3,
  'cutover_version',(SELECT version FROM cutover),
  'blocker_findings',coalesce(sum(n) FILTER(WHERE severity='blocker'),0),
  'review_findings',coalesce(sum(n) FILTER(WHERE severity='review'),0),
  'checks',jsonb_agg(jsonb_build_object('code',code,'severity',severity,'count',n) ORDER BY code))
FROM checks;
ROLLBACK;
