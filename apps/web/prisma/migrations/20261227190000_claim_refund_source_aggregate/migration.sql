-- FIN-D.2B: distinct approved FIN-C requests must not promise the same source twice.
-- Keep approval and proposal snapshots immutable. No ledger postings are introduced.
BEGIN;

CREATE FUNCTION public.crm_claim_settlement_refund_aggregate_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  -- Existing constraints verify the shape, ownership, active approval and
  -- available amount of every individual refund. This guard checks their sum.
  -- Reject and void must remain possible when another financial action makes
  -- a saved plan stale.
  IF TG_OP='UPDATE' AND NEW.status<>'APPROVED' THEN RETURN NULL; END IF;

  IF EXISTS(
    WITH approvals AS (
      SELECT DISTINCT a.id,a.binding
      FROM public."ClaimSettlementLine" l
      JOIN public."ApprovalRequest" a ON a.id=l.binding->>'approvalRequestId'
      WHERE l."settlementId"=NEW.id AND l."lineKind"='CLIENT_COMPENSATION'
    ), stage_totals AS (
      SELECT row->>'stageId' AS stage_id,sum((row->>'amountKopecks')::numeric) AS amount
      FROM approvals a CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN a.binding->>'version'='2' THEN a.binding->'directRefunds' ELSE '[]'::jsonb END) row
      GROUP BY row->>'stageId'
    )
    SELECT 1 FROM stage_totals t LEFT JOIN public."ProjectPayment" p ON p.id=t.stage_id
    WHERE p.id IS NULL OR t.amount>round(p."receivedAmount"*100)
  ) THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_REFUND_STAGE_AGGREGATE_EXCEEDED' USING ERRCODE='23514'; END IF;

  IF EXISTS(
    WITH approvals AS (
      SELECT DISTINCT a.id,a.binding
      FROM public."ClaimSettlementLine" l
      JOIN public."ApprovalRequest" a ON a.id=l.binding->>'approvalRequestId'
      WHERE l."settlementId"=NEW.id AND l."lineKind"='CLIENT_COMPENSATION'
    ), credit_plans AS (
      SELECT a.binding->>'creditId' AS credit_id,
        CASE WHEN a.binding->>'version'='2' THEN (a.binding->>'creditRefundKopecks')::numeric ELSE (a.binding->>'amountKopecks')::numeric END AS amount,
        CASE WHEN a.binding->>'version'='2' THEN jsonb_array_length(a.binding->'releases')>0 ELSE false END AS has_release
      FROM approvals a WHERE a.binding->>'creditId' IS NOT NULL
    ), credit_totals AS (
      SELECT credit_id,sum(amount) AS amount,bool_or(has_release) AS has_release
      FROM credit_plans WHERE amount>0 GROUP BY credit_id HAVING count(*)>1
    )
    SELECT 1 FROM credit_totals t LEFT JOIN public."FinanceCredit" c ON c.id=t.credit_id
    WHERE c.id IS NULL OR t.has_release OR t.amount>c."remainingKopecks"
  ) THEN RAISE EXCEPTION 'CLAIM_SETTLEMENT_REFUND_CREDIT_AGGREGATE_EXCEEDED' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER claim_settlement_refund_aggregate AFTER INSERT OR UPDATE ON public."ClaimSettlement"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.crm_claim_settlement_refund_aggregate_guard();

REVOKE ALL ON FUNCTION public.crm_claim_settlement_refund_aggregate_guard()
  FROM PUBLIC,crm_finance_runtime,crm_finance_auth_broker,crm_trusted_session_issuer,
  crm_payment_receipt_guard,crm_identity_guard,crm_governance_guard,crm_governance_svc;
COMMIT;
