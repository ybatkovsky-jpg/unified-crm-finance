-- FIN-C.5.2 foundation: typed cash purpose, credit balances, append-only credit usage.
CREATE TABLE "FinanceCashDocument" (
  id TEXT NOT NULL PRIMARY KEY,
  "transactionId" TEXT NOT NULL UNIQUE REFERENCES "Transaction"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('CLIENT_RECEIPT','CLIENT_REFUND','SUPPLIER_ADVANCE','SUPPLIER_REFUND')),
  "projectId" TEXT NOT NULL REFERENCES "Project"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "counterpartyId" TEXT REFERENCES "Counterparty"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "amountKopecks" BIGINT NOT NULL CHECK ("amountKopecks" > 0),
  currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency = 'RUB'),
  "businessDate" DATE NOT NULL,
  "periodKey" CHAR(7) NOT NULL,
  "commandKey" TEXT NOT NULL UNIQUE REFERENCES "FinancialCommand"("idempotencyKey") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "createdBy" TEXT NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((kind IN ('SUPPLIER_ADVANCE','SUPPLIER_REFUND') AND "counterpartyId" IS NOT NULL) OR (kind IN ('CLIENT_RECEIPT','CLIENT_REFUND') AND "counterpartyId" IS NULL))
);
CREATE INDEX "FinanceCashDocument_projectId_kind_idx" ON "FinanceCashDocument"("projectId",kind);
CREATE INDEX "FinanceCashDocument_counterpartyId_kind_idx" ON "FinanceCashDocument"("counterpartyId",kind);

CREATE TABLE "FinanceCredit" (
  id TEXT NOT NULL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('CLIENT_OVERPAYMENT','SUPPLIER_ADVANCE')),
  "projectId" TEXT NOT NULL REFERENCES "Project"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "counterpartyId" TEXT REFERENCES "Counterparty"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "originalKopecks" BIGINT NOT NULL CHECK ("originalKopecks" > 0),
  "remainingKopecks" BIGINT NOT NULL CHECK ("remainingKopecks" >= 0 AND "remainingKopecks" <= "originalKopecks"),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','PARTIAL','CLOSED')),
  "sourceCashDocumentId" TEXT NOT NULL UNIQUE REFERENCES "FinanceCashDocument"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "commandKey" TEXT NOT NULL UNIQUE REFERENCES "FinancialCommand"("idempotencyKey") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "createdBy" TEXT NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CHECK ((kind='SUPPLIER_ADVANCE' AND "counterpartyId" IS NOT NULL) OR (kind='CLIENT_OVERPAYMENT' AND "counterpartyId" IS NULL)),
  CHECK ((status='OPEN' AND "remainingKopecks"="originalKopecks") OR (status='PARTIAL' AND "remainingKopecks">0 AND "remainingKopecks"<"originalKopecks") OR (status='CLOSED' AND "remainingKopecks"=0))
);
CREATE INDEX "FinanceCredit_projectId_kind_status_idx" ON "FinanceCredit"("projectId",kind,status);
CREATE INDEX "FinanceCredit_counterpartyId_status_idx" ON "FinanceCredit"("counterpartyId",status);

CREATE TABLE "FinanceCreditMovement" (
  id TEXT NOT NULL PRIMARY KEY,
  "creditId" TEXT NOT NULL REFERENCES "FinanceCredit"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('REFUND','OFFSET')),
  "amountKopecks" BIGINT NOT NULL CHECK ("amountKopecks" > 0),
  "cashDocumentId" TEXT UNIQUE REFERENCES "FinanceCashDocument"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "targetType" TEXT,
  "targetPaymentId" TEXT REFERENCES "ProjectPayment"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "targetInvoiceId" TEXT REFERENCES "Invoice"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "businessDate" DATE NOT NULL,
  "periodKey" CHAR(7) NOT NULL,
  "commandKey" TEXT NOT NULL REFERENCES "FinancialCommand"("idempotencyKey") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "createdBy" TEXT NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((kind='REFUND' AND "cashDocumentId" IS NOT NULL AND "targetType" IS NULL AND "targetPaymentId" IS NULL AND "targetInvoiceId" IS NULL)
      OR (kind='OFFSET' AND "cashDocumentId" IS NULL AND ((("targetType"='PAYMENT_STAGE' AND "targetPaymentId" IS NOT NULL AND "targetInvoiceId" IS NULL) OR ("targetType"='INVOICE' AND "targetInvoiceId" IS NOT NULL AND "targetPaymentId" IS NULL)))))
);
CREATE INDEX "FinanceCreditMovement_creditId_createdAt_idx" ON "FinanceCreditMovement"("creditId","createdAt");
CREATE INDEX "FinanceCreditMovement_commandKey_idx" ON "FinanceCreditMovement"("commandKey");

CREATE FUNCTION finance_cash_document_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cash "Transaction"%ROWTYPE; expected_source TEXT;
BEGIN
  SELECT * INTO cash FROM "Transaction" WHERE id=NEW."transactionId" FOR UPDATE;
  IF NOT FOUND OR cash.status<>'confirmed' OR cash."deletedAt" IS NOT NULL OR cash."invoiceId" IS NOT NULL THEN RAISE EXCEPTION 'FIN_CASH_DOCUMENT_TRANSACTION'; END IF;
  expected_source:=CASE NEW.kind WHEN 'CLIENT_RECEIPT' THEN 'client_receipt' WHEN 'CLIENT_REFUND' THEN 'client_refund' WHEN 'SUPPLIER_ADVANCE' THEN 'supplier_advance' ELSE 'supplier_refund' END;
  IF cash.source<>expected_source OR cash."externalId" IS DISTINCT FROM NEW."commandKey" THEN RAISE EXCEPTION 'FIN_CASH_DOCUMENT_SOURCE'; END IF;
  IF (NEW.kind IN ('CLIENT_RECEIPT','SUPPLIER_REFUND') AND cash.type<>'income') OR (NEW.kind IN ('CLIENT_REFUND','SUPPLIER_ADVANCE') AND cash.type<>'expense') THEN RAISE EXCEPTION 'FIN_CASH_DOCUMENT_DIRECTION'; END IF;
  IF round(cash.amount*100)::bigint<>NEW."amountKopecks" OR cash."projectId" IS DISTINCT FROM NEW."projectId" OR cash."counterpartyId" IS DISTINCT FROM NEW."counterpartyId" THEN RAISE EXCEPTION 'FIN_CASH_DOCUMENT_IDENTITY'; END IF;
  IF cash.date + interval '10 hours' <> NEW."businessDate"::timestamp OR to_char(cash.date + interval '10 hours','YYYY-MM')<>NEW."periodKey" THEN RAISE EXCEPTION 'FIN_CASH_DOCUMENT_PERIOD'; END IF;
  IF NEW.kind='SUPPLIER_ADVANCE' AND EXISTS(SELECT 1 FROM "FinanceCredit" c WHERE c."sourceCashDocumentId"=NEW.id AND c.kind<>'SUPPLIER_ADVANCE') THEN RAISE EXCEPTION 'FIN_CASH_DOCUMENT_KIND'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_cash_document_guard BEFORE INSERT ON "FinanceCashDocument" FOR EACH ROW EXECUTE FUNCTION finance_cash_document_guard();
CREATE FUNCTION finance_cash_document_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'FIN_CASH_DOCUMENT_IMMUTABLE'; END $$;
CREATE TRIGGER finance_cash_document_immutable BEFORE UPDATE OR DELETE ON "FinanceCashDocument" FOR EACH ROW EXECUTE FUNCTION finance_cash_document_immutable();
CREATE TRIGGER finance_cash_document_no_truncate BEFORE TRUNCATE ON "FinanceCashDocument" FOR EACH STATEMENT EXECUTE FUNCTION finance_cash_document_immutable();

CREATE FUNCTION finance_credit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE src "FinanceCashDocument"%ROWTYPE; expected_kind TEXT;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'FIN_CREDIT_IMMUTABLE'; END IF;
  IF TG_OP='INSERT' THEN
    SELECT * INTO src FROM "FinanceCashDocument" WHERE id=NEW."sourceCashDocumentId";
    IF NOT FOUND THEN RAISE EXCEPTION 'FIN_CREDIT_SOURCE_MISMATCH'; END IF;
    IF NEW.kind='CLIENT_OVERPAYMENT' THEN expected_kind := 'CLIENT_RECEIPT'; ELSE expected_kind := 'SUPPLIER_ADVANCE'; END IF;
    IF src."projectId"<>NEW."projectId" OR src.kind<>expected_kind OR NEW."counterpartyId" IS DISTINCT FROM src."counterpartyId" OR NEW."originalKopecks">src."amountKopecks" THEN RAISE EXCEPTION 'FIN_CREDIT_SOURCE_MISMATCH'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.id<>OLD.id OR NEW.kind<>OLD.kind OR NEW."projectId"<>OLD."projectId" OR NEW."counterpartyId" IS DISTINCT FROM OLD."counterpartyId" OR NEW."originalKopecks"<>OLD."originalKopecks" OR NEW."sourceCashDocumentId"<>OLD."sourceCashDocumentId" OR NEW."commandKey"<>OLD."commandKey" OR NEW."createdBy"<>OLD."createdBy" OR NEW."createdAt"<>OLD."createdAt" THEN RAISE EXCEPTION 'FIN_CREDIT_IMMUTABLE'; END IF;
  IF NEW."remainingKopecks">OLD."remainingKopecks" THEN RAISE EXCEPTION 'FIN_CREDIT_BALANCE_INCREASE'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_credit_guard BEFORE INSERT OR UPDATE OR DELETE ON "FinanceCredit" FOR EACH ROW EXECUTE FUNCTION finance_credit_guard();
CREATE TRIGGER finance_credit_no_truncate BEFORE TRUNCATE ON "FinanceCredit" FOR EACH STATEMENT EXECUTE FUNCTION finance_cash_document_immutable();

CREATE FUNCTION finance_credit_movement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c "FinanceCredit"%ROWTYPE; cash "FinanceCashDocument"%ROWTYPE; obj_project TEXT; obj_counterparty TEXT;
BEGIN
  IF EXISTS(SELECT 1 FROM "PeriodClose" WHERE period=NEW."periodKey" AND "isClosed") THEN RAISE EXCEPTION 'CRM_PERIOD_CLOSED: credit movement % is closed',NEW."periodKey"; END IF;
  SELECT * INTO c FROM "FinanceCredit" WHERE id=NEW."creditId" FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIN_CREDIT_NOT_FOUND'; END IF;
  IF c.status='CLOSED' OR c."remainingKopecks"=0 OR NEW."amountKopecks">c."remainingKopecks" THEN RAISE EXCEPTION 'FIN_CREDIT_INSUFFICIENT'; END IF;
  IF NEW.kind='REFUND' THEN
    SELECT * INTO cash FROM "FinanceCashDocument" WHERE id=NEW."cashDocumentId";
    IF NOT FOUND OR NEW."amountKopecks"<>cash."amountKopecks" OR cash."projectId"<>c."projectId" OR cash."counterpartyId" IS DISTINCT FROM c."counterpartyId" OR (c.kind='CLIENT_OVERPAYMENT' AND cash.kind<>'CLIENT_REFUND') OR (c.kind='SUPPLIER_ADVANCE' AND cash.kind<>'SUPPLIER_REFUND') THEN RAISE EXCEPTION 'FIN_CREDIT_REFUND_MISMATCH'; END IF;
    IF cash."periodKey"<>NEW."periodKey" OR cash."businessDate"<>NEW."businessDate" THEN RAISE EXCEPTION 'FIN_CREDIT_PERIOD_MISMATCH'; END IF;
  ELSE
    IF c.kind='CLIENT_OVERPAYMENT' AND NEW."targetType"='PAYMENT_STAGE' THEN
      SELECT pp."projectId",NULL INTO obj_project,obj_counterparty FROM "ProjectPayment" pp WHERE pp.id=NEW."targetPaymentId";
    ELSIF c.kind='SUPPLIER_ADVANCE' AND NEW."targetType"='INVOICE' THEN
      SELECT i."projectId",i."supplierId" INTO obj_project,obj_counterparty FROM "Invoice" i WHERE i.id=NEW."targetInvoiceId";
    ELSE RAISE EXCEPTION 'FIN_CREDIT_OFFSET_TARGET'; END IF;
    IF obj_project IS DISTINCT FROM c."projectId" OR obj_counterparty IS DISTINCT FROM c."counterpartyId" THEN RAISE EXCEPTION 'FIN_CREDIT_OFFSET_SCOPE'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_credit_movement_guard BEFORE INSERT ON "FinanceCreditMovement" FOR EACH ROW EXECUTE FUNCTION finance_credit_movement_guard();
CREATE FUNCTION finance_credit_movement_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'FIN_CREDIT_MOVEMENT_IMMUTABLE'; END $$;
CREATE TRIGGER finance_credit_movement_immutable BEFORE UPDATE OR DELETE ON "FinanceCreditMovement" FOR EACH ROW EXECUTE FUNCTION finance_credit_movement_immutable();
CREATE TRIGGER finance_credit_movement_no_truncate BEFORE TRUNCATE ON "FinanceCreditMovement" FOR EACH STATEMENT EXECUTE FUNCTION finance_credit_movement_immutable();

CREATE FUNCTION finance_credit_balance_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cid TEXT; c "FinanceCredit"%ROWTYPE; used BIGINT;
BEGIN
  IF TG_TABLE_NAME='FinanceCredit' THEN cid:=NEW.id; ELSE cid:=NEW."creditId"; END IF;
  SELECT * INTO c FROM "FinanceCredit" WHERE id=cid FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT COALESCE(sum("amountKopecks"),0)::bigint INTO used FROM "FinanceCreditMovement" WHERE "creditId"=cid;
  IF c."remainingKopecks" <> c."originalKopecks" - used THEN RAISE EXCEPTION 'FIN_CREDIT_BALANCE_MISMATCH'; END IF;
  IF used<0 THEN RAISE EXCEPTION 'FIN_CREDIT_BALANCE_MISMATCH'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER finance_credit_balance_commit_guard AFTER INSERT OR UPDATE OR DELETE ON "FinanceCredit" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_credit_balance_commit_guard();
CREATE CONSTRAINT TRIGGER finance_credit_movement_balance_commit_guard AFTER INSERT OR UPDATE OR DELETE ON "FinanceCreditMovement" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_credit_balance_commit_guard();

CREATE FUNCTION finance_cash_document_reverse_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cnt INTEGER := 0;
BEGIN
  IF NEW.source IN ('client_receipt','client_refund','supplier_advance','supplier_refund') THEN
    SELECT count(*) INTO cnt FROM "FinanceCashDocument" WHERE "transactionId"=NEW.id;
    IF cnt<>1 THEN RAISE EXCEPTION 'FIN_CASH_DOCUMENT_REQUIRED'; END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER finance_cash_document_reverse_commit_guard AFTER INSERT OR UPDATE OF source ON "Transaction" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_cash_document_reverse_commit_guard();
