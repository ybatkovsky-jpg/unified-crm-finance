-- Private SQL equivalents of the existing acceptance-coverage and client
-- receipt classification rules, for atomic receipt posting in the future RPC.
BEGIN;
GRANT SELECT ON public."Project", public."AcceptanceAct", public."ContractObligation",
  public."AcceptanceAllocation", public."RevenueRecognition", public."DesignerBonus",
  public."DesignerBonusQualification", public."FinanceOutbox" TO crm_payment_receipt_guard;
GRANT INSERT ON public."DesignerBonusQualification", public."FinanceOutbox" TO crm_payment_receipt_guard;

CREATE FUNCTION crm_finance_guard.full_acceptance_coverage(p_project text)
RETURNS boolean LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  WITH project AS (
    SELECT id, "contractId", "contractAmount" * 100 AS amount
    FROM public."Project" WHERE id = p_project AND "deletedAt" IS NULL AND currency = 'RUB'
  ), acts AS (
    SELECT id, status, "signedAt" FROM public."AcceptanceAct" WHERE "projectId" = p_project
  ), obligations AS (
    SELECT id, "contractId", currency, "amountKopecks"
    FROM public."ContractObligation" WHERE "projectId" = p_project
  ), allocations AS (
    SELECT a.id, a."acceptanceActId", a."obligationId", a."amountKopecks",
      coalesce((SELECT sum(r."amountKopecks") FROM public."RevenueRecognition" r
        WHERE r."allocationId" = a.id), 0) AS recognized
    FROM public."AcceptanceAllocation" a JOIN acts ON acts.id = a."acceptanceActId"
  )
  SELECT coalesce((
    SELECT project.amount > 0
      AND EXISTS (SELECT 1 FROM acts)
      AND NOT EXISTS (SELECT 1 FROM acts WHERE status <> 'signed' OR "signedAt" IS NULL)
      AND NOT EXISTS (SELECT 1 FROM obligations WHERE "contractId" IS DISTINCT FROM project."contractId" OR currency <> 'RUB')
      AND CASE
        WHEN NOT EXISTS (SELECT 1 FROM obligations)
            AND NOT EXISTS (SELECT 1 FROM allocations)
            AND (SELECT count(*) FROM acts) = 1 THEN true
        ELSE EXISTS (SELECT 1 FROM obligations)
          AND (SELECT sum("amountKopecks") FROM obligations) = project.amount
          AND NOT EXISTS (SELECT 1 FROM allocations a LEFT JOIN obligations o ON o.id = a."obligationId"
            WHERE o.id IS NULL OR a."amountKopecks" <= 0 OR a.recognized <> a."amountKopecks")
          AND NOT EXISTS (SELECT 1 FROM acts WHERE NOT EXISTS (
            SELECT 1 FROM allocations WHERE "acceptanceActId" = acts.id))
          AND NOT EXISTS (SELECT 1 FROM obligations o WHERE o."amountKopecks" <= 0 OR
            coalesce((SELECT sum(a.recognized) FROM allocations a WHERE a."obligationId" = o.id), 0) <> o."amountKopecks")
      END
    FROM project
  ), false);
$$;

CREATE FUNCTION crm_finance_guard.net_client_receipts(p_project text)
RETURNS TABLE (net_kopecks numeric, receipt_ids jsonb)
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  WITH receipts AS (
    SELECT t.id, t.amount * 100 AS amount
    FROM public."Transaction" t
    WHERE t."projectId" = p_project AND t.type = 'income' AND t.status = 'confirmed' AND t."deletedAt" IS NULL
      AND ((t.source = 'manual' AND t."paymentType" IS NOT NULL) OR EXISTS (
        SELECT 1 FROM public."FinanceCashDocument" d WHERE d."transactionId" = t.id AND d.kind = 'CLIENT_RECEIPT'))
  )
  SELECT coalesce(sum(amount), 0) - coalesce((
      SELECT sum(d."amountKopecks") FROM public."FinanceCashDocument" d
      WHERE d."projectId" = p_project AND d.kind = 'CLIENT_REFUND'
    ), 0),
    coalesce(jsonb_agg(id ORDER BY id COLLATE "C"), '[]'::jsonb)
  FROM receipts;
$$;

-- Caller is the future trusted RPC, already holding U0/User/F3/Project.
-- Qualification and durable outbox insertion are both inside the receipt tx.
CREATE FUNCTION crm_finance_guard.qualify_and_enqueue_receipt_bonus(
  p_project text, p_actor text, p_event_key text, p_at timestamptz
)
RETURNS void LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  bonus public."DesignerBonus"%ROWTYPE;
  contract_kopecks bigint;
  net numeric;
  receipts jsonb;
  business_date date;
BEGIN
  SELECT * INTO bonus FROM public."DesignerBonus" WHERE "projectId" = p_project;
  IF NOT FOUND OR bonus.status <> 'pending' THEN RETURN; END IF;
  IF bonus."designerId" IS NOT NULL AND bonus.amount > 0
    AND NOT EXISTS (SELECT 1 FROM public."DesignerBonusQualification" WHERE "bonusId" = bonus.id)
    AND crm_finance_guard.full_acceptance_coverage(p_project) THEN
    SELECT ("contractAmount" * 100)::bigint INTO contract_kopecks FROM public."Project" WHERE id = p_project;
    SELECT net_kopecks, receipt_ids INTO net, receipts FROM crm_finance_guard.net_client_receipts(p_project);
    IF contract_kopecks > 0 AND net >= contract_kopecks THEN
      business_date := ((p_at AT TIME ZONE 'UTC') + interval '10 hours')::date;
      INSERT INTO public."DesignerBonusQualification" (
        id, "bonusId", "projectId", "qualifiedAt", "businessDate", "periodKey", "amountKopecks", "performerId",
        "contractKopecks", "confirmedPaymentKopecks", proof, "actorId"
      ) VALUES (
        gen_random_uuid()::text, bonus.id, p_project, p_at, business_date, to_char(business_date, 'YYYY-MM'),
        (bonus.amount * 100)::bigint, bonus."designerId", contract_kopecks, net::bigint,
        jsonb_build_object(
          'signedAcceptanceActIds', (SELECT coalesce(jsonb_agg(id ORDER BY id), '[]'::jsonb)
            FROM public."AcceptanceAct" WHERE "projectId" = p_project AND status = 'signed'),
          'originalRevenueRecognitionIds', (SELECT coalesce(jsonb_agg(id ORDER BY id), '[]'::jsonb)
            FROM public."RevenueRecognition" WHERE "projectId" = p_project AND "entryType" = 'ORIGINAL'),
          'confirmedIncomeTransactionIds', receipts
        ), p_actor
      ) ON CONFLICT ("bonusId") DO NOTHING;
    END IF;
  END IF;
  INSERT INTO public."FinanceOutbox" (id, topic, "dedupeKey", payload, "availableAt", "updatedAt")
  VALUES (gen_random_uuid()::text, 'DESIGNER_BONUS_RECONCILE', 'designer-bonus-reconcile:' || p_event_key,
    jsonb_build_object('projectId', p_project, 'actorId', p_actor,
      'qualifiedAt', to_char(p_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
    p_at, p_at)
  ON CONFLICT ("dedupeKey") DO NOTHING;
END $$;
ALTER FUNCTION crm_finance_guard.full_acceptance_coverage(text) OWNER TO crm_payment_receipt_guard;
ALTER FUNCTION crm_finance_guard.net_client_receipts(text) OWNER TO crm_payment_receipt_guard;
ALTER FUNCTION crm_finance_guard.qualify_and_enqueue_receipt_bonus(text,text,text,timestamptz) OWNER TO crm_payment_receipt_guard;
REVOKE ALL ON FUNCTION crm_finance_guard.full_acceptance_coverage(text),
  crm_finance_guard.net_client_receipts(text),
  crm_finance_guard.qualify_and_enqueue_receipt_bonus(text,text,text,timestamptz) FROM PUBLIC, crm_finance_runtime, crm_finance_auth_broker;
COMMIT;
