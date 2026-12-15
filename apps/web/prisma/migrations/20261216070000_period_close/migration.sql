-- Additive FIN-45..48. Prisma stores DateTime as UTC timestamp without time zone.
CREATE TABLE "PeriodClose" (
  id TEXT PRIMARY KEY, period TEXT NOT NULL UNIQUE,
  "isClosed" BOOLEAN NOT NULL DEFAULT true, "isReopened" BOOLEAN NOT NULL DEFAULT false,
  "closedBy" TEXT NOT NULL, "closedAt" TIMESTAMP(3) NOT NULL,
  "reopenedBy" TEXT, "reopenedAt" TIMESTAMP(3), note TEXT, reason TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT period_close_format CHECK (period ~ '^[1-9][0-9]{3}(-Q[1-4]|-(0[1-9]|1[0-2]))?$'),
  CONSTRAINT period_close_state CHECK ("isClosed" <> "isReopened" AND
    ("isClosed" OR ("reopenedBy" IS NOT NULL AND "reopenedAt" IS NOT NULL AND length(btrim(coalesce(reason,'')))>0)))
);

-- A single namespace serializes closing/reopening against financial fact writers.
-- Readers/writers of different financial facts can still run concurrently.
CREATE FUNCTION financial_period_lock() RETURNS void LANGUAGE plpgsql VOLATILE AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'CRM_PERIOD_CLOSED: financial mutations require READ COMMITTED' USING ERRCODE='23514';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(19261216,45);
END $$;

CREATE FUNCTION assert_financial_period_open(d timestamp) RETURNS void LANGUAGE plpgsql VOLATILE AS $$
DECLARE blocked text;
BEGIN
  IF d IS NULL THEN RETURN; END IF;
  PERFORM financial_period_lock();
  SELECT period INTO blocked FROM "PeriodClose" WHERE "isClosed" AND period IN
    (to_char(d,'YYYY'),to_char(d,'YYYY')||'-Q'||extract(quarter from d)::int,to_char(d,'YYYY-MM'))
    ORDER BY length(period),period LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'CRM_PERIOD_CLOSED: %',blocked USING ERRCODE='23514';
  END IF;
END $$;

CREATE FUNCTION financial_period_writer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM financial_period_lock(); RETURN NULL; END $$;

CREATE FUNCTION period_close_writer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'CRM_PERIOD_CLOSED: closing requires READ COMMITTED' USING ERRCODE='23514';
  END IF;
  PERFORM pg_advisory_xact_lock(19261216,45);
  RETURN NULL;
END $$;
CREATE TRIGGER period_close_serialize BEFORE INSERT OR UPDATE OR DELETE ON "PeriodClose"
FOR EACH STATEMENT EXECUTE FUNCTION period_close_writer();

CREATE FUNCTION period_close_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor text; verb text; old_row jsonb;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CRM_PERIOD_CLOSED: history cannot be deleted' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' THEN
    IF NEW.id<>OLD.id OR NEW.period<>OLD.period OR NEW."createdAt"<>OLD."createdAt" OR NEW."isClosed"=OLD."isClosed" THEN
      RAISE EXCEPTION 'CRM_PERIOD_CLOSED: invalid state transition' USING ERRCODE='23514';
    END IF;
    old_row:=to_jsonb(OLD);
  ELSIF NOT NEW."isClosed" THEN
    RAISE EXCEPTION 'CRM_PERIOD_CLOSED: initial state must be closed' USING ERRCODE='23514';
  END IF;
  actor:=CASE WHEN NEW."isClosed" THEN NEW."closedBy" ELSE NEW."reopenedBy" END;
  verb:=CASE WHEN NEW."isClosed" THEN 'close' ELSE 'reopen' END;
  INSERT INTO "AuditLog" ("id","userId","entityType","entityId","action","changes","metadata","createdAt")
  VALUES(gen_random_uuid()::text,actor,'period_close',NEW.id,verb,jsonb_build_object('before',old_row,'after',to_jsonb(NEW)),
    jsonb_build_object('period',NEW.period,'reason',CASE WHEN NEW."isClosed" THEN NEW.note ELSE NEW.reason END),now());
  RETURN NEW;
END $$;
CREATE TRIGGER period_close_audit BEFORE INSERT OR UPDATE OR DELETE ON "PeriodClose"
FOR EACH ROW EXECUTE FUNCTION period_close_history();

-- Protect both old and new effective dates, including soft deletion, deconfirmation,
-- pending -> confirmed and moving an existing fact across calendar boundaries.
CREATE FUNCTION guard_ledger_period() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d timestamp;
BEGIN
  IF TG_OP<>'INSERT' THEN
    IF OLD.status='confirmed' AND OLD."deletedAt" IS NULL THEN PERFORM assert_financial_period_open(OLD.date); END IF;
  END IF;
  IF TG_OP<>'DELETE' THEN
    IF NEW.status='confirmed' AND NEW."deletedAt" IS NULL THEN
      PERFORM assert_financial_period_open(NEW.date);
      -- A later ledger entry can suppress a previously recognized management fallback.
      IF NEW.type='expense' THEN
        IF NEW."invoiceId" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "Transaction" t WHERE t."invoiceId"=NEW."invoiceId" AND t.type='expense' AND t.status='confirmed' AND t."deletedAt" IS NULL AND t.id<>NEW.id) THEN
          SELECT "paidAt" INTO d FROM "Invoice" WHERE id=NEW."invoiceId" AND status<>'cancelled';
          PERFORM assert_financial_period_open(d);
        END IF;
        IF NEW."externalId" IS NOT NULL THEN
          d:=NULL;
          IF NEW.source='delivery_cost' THEN SELECT "actualDate" INTO d FROM "Delivery" WHERE id=NEW."externalId" AND status='delivered' AND "projectId"=NEW."projectId";
          ELSIF NEW.source='installation_cost' THEN SELECT "actualEndDate" INTO d FROM "Installation" WHERE id=NEW."externalId" AND status='completed' AND "projectId"=NEW."projectId";
          ELSIF NEW.source='designer_bonus' THEN SELECT "paidAt" INTO d FROM "DesignerBonus" WHERE id=NEW."externalId" AND status='paid' AND "projectId"=NEW."projectId";
          END IF;
          IF d IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "Transaction" t WHERE t.source=NEW.source AND t."externalId"=NEW."externalId" AND t.type='expense' AND t.status='confirmed' AND t."deletedAt" IS NULL AND t.id<>NEW.id) THEN
            PERFORM assert_financial_period_open(d);
          END IF;
        END IF;
      END IF;
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;

-- Management expense facts have their own effective dates. Cashflow planned rows
-- are not actuals; transition to paid is checked using the actual date.
CREATE FUNCTION guard_dated_financial_fact() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE row_data jsonb; d timestamp; op integer;
BEGIN
  FOR op IN 1..2 LOOP
    IF op=1 THEN IF TG_OP='INSERT' THEN CONTINUE; END IF; row_data:=to_jsonb(OLD);
    ELSE IF TG_OP='DELETE' THEN CONTINUE; END IF; row_data:=to_jsonb(NEW); END IF;
    IF row_data->>TG_ARGV[0]=TG_ARGV[1] THEN
      d:=(row_data->>TG_ARGV[2])::timestamp;
      IF d IS NULL AND op=2 THEN RAISE EXCEPTION 'CRM_PERIOD_CLOSED: financial fact requires effective date' USING ERRCODE='23514'; END IF;
      PERFORM assert_financial_period_open(d);
    END IF;
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;

CREATE FUNCTION guard_closed_warehouse_coverage(project_id text, bom_id text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE d timestamp;
BEGIN
  IF bom_id IS NULL THEN RETURN; END IF;
  FOR d IN SELECT "createdAt" FROM "WarehouseTransaction" WHERE type='out' AND "projectId"=project_id AND "bomItemId"=bom_id LOOP
    PERFORM assert_financial_period_open(d);
  END LOOP;
END $$;
CREATE FUNCTION guard_invoice_period() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE item record;
BEGIN
  IF TG_OP<>'INSERT' THEN
    PERFORM assert_financial_period_open(OLD."paidAt");
    -- Unpaid invoice edits/reopen/delete may alter obligations and warehouse coverage.
    IF TG_OP='DELETE' THEN
      PERFORM assert_financial_period_open(OLD."receivedAt");
    ELSIF (NEW.status,NEW."totalAmount",NEW."projectId",NEW."supplierId",NEW."receivedAt") IS DISTINCT FROM
          (OLD.status,OLD."totalAmount",OLD."projectId",OLD."supplierId",OLD."receivedAt") THEN
      PERFORM assert_financial_period_open(OLD."receivedAt");
      PERFORM assert_financial_period_open(NEW."receivedAt");
    END IF;
    IF TG_OP='DELETE' OR (TG_OP='UPDATE' AND ((OLD.status='cancelled') IS DISTINCT FROM (NEW.status='cancelled') OR OLD."projectId" IS DISTINCT FROM NEW."projectId")) THEN
      FOR item IN SELECT "bomItemId" FROM "InvoiceItem" WHERE "invoiceId"=OLD.id LOOP
        PERFORM guard_closed_warehouse_coverage(OLD."projectId",item."bomItemId");
        IF TG_OP='UPDATE' AND OLD."projectId" IS DISTINCT FROM NEW."projectId" THEN
          PERFORM guard_closed_warehouse_coverage(NEW."projectId",item."bomItemId");
        END IF;
      END LOOP;
    END IF;
  END IF;
  IF TG_OP<>'DELETE' THEN
    PERFORM assert_financial_period_open(NEW."paidAt");
    IF TG_OP='INSERT' THEN PERFORM assert_financial_period_open(NEW."receivedAt"); END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END $$;

CREATE FUNCTION guard_invoice_item_period() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE inv record; row_data jsonb; op integer;
BEGIN
  IF TG_OP='UPDATE' AND (OLD."invoiceId",OLD."bomItemId",OLD.quantity,OLD.price,OLD."totalPrice") IS NOT DISTINCT FROM
      (NEW."invoiceId",NEW."bomItemId",NEW.quantity,NEW.price,NEW."totalPrice") THEN RETURN NEW; END IF;
  FOR op IN 1..2 LOOP
    IF op=1 THEN IF TG_OP='INSERT' THEN CONTINUE; END IF; row_data:=to_jsonb(OLD);
    ELSE IF TG_OP='DELETE' THEN CONTINUE; END IF; row_data:=to_jsonb(NEW); END IF;
    SELECT "projectId","paidAt","receivedAt",status INTO inv FROM "Invoice" WHERE id=row_data->>'invoiceId';
    IF FOUND THEN
      PERFORM assert_financial_period_open(inv."paidAt");
      PERFORM assert_financial_period_open(inv."receivedAt");
      IF inv.status<>'cancelled' THEN PERFORM guard_closed_warehouse_coverage(inv."projectId",row_data->>'bomItemId'); END IF;
    END IF;
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;

CREATE FUNCTION guard_warehouse_period() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE row_data jsonb; op integer; d timestamp;
BEGIN
  FOR op IN 1..2 LOOP
    IF op=1 THEN IF TG_OP='INSERT' THEN CONTINUE; END IF; row_data:=to_jsonb(OLD);
    ELSE IF TG_OP='DELETE' THEN CONTINUE; END IF; row_data:=to_jsonb(NEW); END IF;
    IF row_data->>'type' IN ('in','out') THEN
      PERFORM assert_financial_period_open((row_data->>'createdAt')::timestamp);
    END IF;
    -- Earlier backdated issues can change which later issues are invoice-covered.
    IF row_data->>'type'='out' AND row_data->>'bomItemId' IS NOT NULL THEN
      FOR d IN SELECT "createdAt" FROM "WarehouseTransaction"
       WHERE type='out' AND "projectId"=row_data->>'projectId' AND "bomItemId"=row_data->>'bomItemId'
       AND "createdAt">=(row_data->>'createdAt')::timestamp LOOP
        PERFORM assert_financial_period_open(d);
      END LOOP;
    END IF;
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE FUNCTION guard_legacy_bom_price() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d timestamp;
BEGIN
  IF TG_OP='DELETE' OR NEW.price IS DISTINCT FROM OLD.price THEN
    FOR d IN SELECT "createdAt" FROM "WarehouseTransaction" WHERE type='out' AND "bomItemId"=OLD.id AND "unitCost" IS NULL LOOP
      PERFORM assert_financial_period_open(d);
    END LOOP;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;

-- BEFORE STATEMENT obtains the shared lock before row-trigger reads. The
-- VOLATILE functions read the current committed period state after waiting.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['Transaction','Invoice','InvoiceItem','Delivery','Installation','DesignerBonus','CashFlowPayment','WarehouseTransaction','BOMItem'] LOOP
    EXECUTE format('CREATE TRIGGER period_writer_lock BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH STATEMENT EXECUTE FUNCTION financial_period_writer()',t);
  END LOOP;
END $$;
CREATE TRIGGER aa_period_ledger BEFORE INSERT OR UPDATE OR DELETE ON "Transaction" FOR EACH ROW EXECUTE FUNCTION guard_ledger_period();
CREATE TRIGGER aa_period_invoice BEFORE INSERT OR UPDATE OR DELETE ON "Invoice" FOR EACH ROW EXECUTE FUNCTION guard_invoice_period();
CREATE TRIGGER aa_period_invoice_item BEFORE INSERT OR UPDATE OR DELETE ON "InvoiceItem" FOR EACH ROW EXECUTE FUNCTION guard_invoice_item_period();
CREATE TRIGGER aa_period_delivery BEFORE INSERT OR UPDATE OR DELETE ON "Delivery" FOR EACH ROW EXECUTE FUNCTION guard_dated_financial_fact('status','delivered','actualDate');
CREATE TRIGGER aa_period_installation BEFORE INSERT OR UPDATE OR DELETE ON "Installation" FOR EACH ROW EXECUTE FUNCTION guard_dated_financial_fact('status','completed','actualEndDate');
CREATE TRIGGER aa_period_bonus BEFORE INSERT OR UPDATE OR DELETE ON "DesignerBonus" FOR EACH ROW EXECUTE FUNCTION guard_dated_financial_fact('status','paid','paidAt');
CREATE TRIGGER aa_period_cashflow BEFORE INSERT OR UPDATE OR DELETE ON "CashFlowPayment" FOR EACH ROW EXECUTE FUNCTION guard_dated_financial_fact('status','paid','date');
CREATE TRIGGER aa_period_warehouse BEFORE INSERT OR UPDATE OR DELETE ON "WarehouseTransaction" FOR EACH ROW EXECUTE FUNCTION guard_warehouse_period();
CREATE TRIGGER aa_period_bom_price BEFORE UPDATE OR DELETE ON "BOMItem" FOR EACH ROW EXECUTE FUNCTION guard_legacy_bom_price();

CREATE FUNCTION guard_stage_period() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d timestamp;
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD."receivedAmount"<>0 THEN
      FOR d IN SELECT date FROM "Transaction" WHERE "projectId"=OLD."projectId" AND "paymentType"=OLD."paymentType" AND type='income' AND status='confirmed' AND "deletedAt" IS NULL LOOP
        PERFORM assert_financial_period_open(d);
      END LOOP;
      PERFORM assert_financial_period_open(OLD."receivedAt");
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='UPDATE' AND (OLD."receivedAmount",OLD."transactionId",OLD."receivedAt",OLD."paymentType",OLD."projectId",OLD."paymentMethod",OLD.status) IS NOT DISTINCT FROM
    (NEW."receivedAmount",NEW."transactionId",NEW."receivedAt",NEW."paymentType",NEW."projectId",NEW."paymentMethod",NEW.status) THEN RETURN NEW; END IF;
  IF NEW."receivedAmount"<>0 THEN
    -- A new open receipt can extend the cumulative stage without changing old facts.
    IF TG_OP='UPDATE' AND NEW."receivedAmount">OLD."receivedAmount" AND NEW."transactionId" IS DISTINCT FROM OLD."transactionId"
      AND NEW."projectId"=OLD."projectId" AND NEW."paymentType"=OLD."paymentType" AND EXISTS(
        SELECT 1 FROM "Transaction" t WHERE t.id=NEW."transactionId" AND t."projectId"=NEW."projectId" AND t."paymentType"=NEW."paymentType"
        AND t.type='income' AND t.status='confirmed' AND t."deletedAt" IS NULL AND t.amount=NEW."receivedAmount"-OLD."receivedAmount") THEN
      SELECT date INTO d FROM "Transaction" WHERE id=NEW."transactionId";
      PERFORM assert_financial_period_open(d);
      RETURN NEW;
    END IF;
    FOR d IN SELECT date FROM "Transaction" WHERE "projectId"=NEW."projectId" AND "paymentType"=NEW."paymentType" AND type='income' AND status='confirmed' AND "deletedAt" IS NULL LOOP
      PERFORM assert_financial_period_open(d);
    END LOOP;
    PERFORM assert_financial_period_open(NEW."receivedAt");
  END IF;
  IF TG_OP='UPDATE' AND OLD."receivedAmount"<>0 THEN
    FOR d IN SELECT date FROM "Transaction" WHERE "projectId"=OLD."projectId" AND "paymentType"=OLD."paymentType" AND type='income' AND status='confirmed' AND "deletedAt" IS NULL LOOP
      PERFORM assert_financial_period_open(d);
    END LOOP;
    PERFORM assert_financial_period_open(OLD."receivedAt");
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER period_writer_lock BEFORE INSERT OR UPDATE OR DELETE ON "ProjectPayment" FOR EACH STATEMENT EXECUTE FUNCTION financial_period_writer();
CREATE TRIGGER aa_period_stage BEFORE INSERT OR UPDATE OR DELETE ON "ProjectPayment" FOR EACH ROW EXECUTE FUNCTION guard_stage_period();

-- Project visibility affects bounded reports; E01 already retains ledger and
-- other financial references. Also protect operational-only projects, including
-- restoration of archived rows. Operational completion itself is not blocked.
CREATE FUNCTION guard_project_period_visibility() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d timestamp;
BEGIN
  IF TG_OP='UPDATE' AND (OLD."deletedAt" IS NULL)=(NEW."deletedAt" IS NULL) THEN RETURN NEW; END IF;
  PERFORM financial_period_lock();
  FOR d IN
    SELECT date FROM "Transaction" WHERE "projectId"=OLD.id AND status='confirmed' AND "deletedAt" IS NULL
    UNION ALL SELECT t.date FROM "Transaction" t JOIN "Invoice" i ON i.id=t."invoiceId" WHERE i."projectId"=OLD.id AND t.status='confirmed' AND t."deletedAt" IS NULL
    UNION ALL SELECT "paidAt" FROM "Invoice" WHERE "projectId"=OLD.id AND status<>'cancelled'
    UNION ALL SELECT "actualDate" FROM "Delivery" WHERE "projectId"=OLD.id AND status='delivered'
    UNION ALL SELECT "actualEndDate" FROM "Installation" WHERE "projectId"=OLD.id AND status='completed'
    UNION ALL SELECT "paidAt" FROM "DesignerBonus" WHERE "projectId"=OLD.id AND status='paid'
    UNION ALL SELECT "createdAt" FROM "WarehouseTransaction" WHERE "projectId"=OLD.id AND type='out'
    UNION ALL SELECT date FROM "CashFlowPayment" WHERE "projectId"=OLD.id AND status='paid'
  LOOP PERFORM assert_financial_period_open(d); END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER aa_period_project_visibility BEFORE UPDATE OF "deletedAt" OR DELETE ON "Project" FOR EACH ROW EXECUTE FUNCTION guard_project_period_visibility();

-- Financial operational facts must not appear on an archived project, including
-- a race with project archiving. Reuse E01's project row share lock and check.
CREATE FUNCTION require_active_operational_fact_project() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE archived_at timestamp; relevant boolean;
BEGIN
  relevant:=(TG_TABLE_NAME='Delivery' AND NEW.status='delivered') OR (TG_TABLE_NAME='Installation' AND NEW.status='completed');
  IF relevant THEN
    SELECT "deletedAt" INTO archived_at FROM "Project" WHERE id=NEW."projectId" FOR SHARE;
    IF NOT FOUND OR archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'CRM_PERIOD_CLOSED: financial fact requires active project' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER active_operational_fact BEFORE INSERT OR UPDATE ON "Delivery" FOR EACH ROW EXECUTE FUNCTION require_active_operational_fact_project();
CREATE TRIGGER active_operational_fact BEFORE INSERT OR UPDATE ON "Installation" FOR EACH ROW EXECUTE FUNCTION require_active_operational_fact_project();
