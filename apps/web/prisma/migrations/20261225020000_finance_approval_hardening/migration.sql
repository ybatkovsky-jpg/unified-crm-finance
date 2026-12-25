-- FIN-C.5.5.2 remediation (C552-R01..R04): additive DB hardening on top of migration110.
-- Migration110 is not rewritten. Planned RELEASE migration moves to 112.

-- R01: supplier-advance binding must be complete, correctly typed and match the actual supplier requisites.
CREATE OR REPLACE FUNCTION finance_supplier_binding_valid(b JSONB, p_project TEXT, p_counterparty TEXT, p_amount NUMERIC) RETURNS BOOLEAN LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF b IS NULL OR jsonb_typeof(b) <> 'object' THEN RETURN FALSE; END IF;
  IF NOT (b ? 'kind') OR jsonb_typeof(b->'kind') <> 'string' OR b->>'kind' IS DISTINCT FROM 'supplier_advance' THEN RETURN FALSE; END IF;
  IF NOT (b ? 'projectId') OR jsonb_typeof(b->'projectId') <> 'string' OR b->>'projectId' IS DISTINCT FROM p_project THEN RETURN FALSE; END IF;
  IF NOT (b ? 'counterpartyId') OR jsonb_typeof(b->'counterpartyId') <> 'string' OR b->>'counterpartyId' IS DISTINCT FROM p_counterparty THEN RETURN FALSE; END IF;
  IF NOT (b ? 'amountKopecks') OR jsonb_typeof(b->'amountKopecks') <> 'number' THEN RETURN FALSE; END IF;
  IF (b->>'amountKopecks')::numeric IS DISTINCT FROM round(p_amount * 100) THEN RETURN FALSE; END IF;
  IF NOT (b ? 'paymentRevision') OR jsonb_typeof(b->'paymentRevision') <> 'number' THEN RETURN FALSE; END IF;
  IF (b->>'paymentRevision')::numeric <> trunc((b->>'paymentRevision')::numeric) THEN RETURN FALSE; END IF;
  IF NOT (b ? 'description') OR jsonb_typeof(b->'description') <> 'string' THEN RETURN FALSE; END IF;
  IF NOT (b ? 'supplier') OR jsonb_typeof(b->'supplier') <> 'object' THEN RETURN FALSE; END IF;
  IF NOT ((b->'supplier') ? 'name') OR jsonb_typeof(b->'supplier'->'name') <> 'string' THEN RETURN FALSE; END IF;
  IF NOT ((b->'supplier') ? 'inn') OR jsonb_typeof(b->'supplier'->'inn') NOT IN ('string','null') THEN RETURN FALSE; END IF;
  IF NOT ((b->'supplier') ? 'kpp') OR jsonb_typeof(b->'supplier'->'kpp') NOT IN ('string','null') THEN RETURN FALSE; END IF;
  IF NOT ((b->'supplier') ? 'bankName') OR jsonb_typeof(b->'supplier'->'bankName') NOT IN ('string','null') THEN RETURN FALSE; END IF;
  IF NOT ((b->'supplier') ? 'bankAccount') OR jsonb_typeof(b->'supplier'->'bankAccount') NOT IN ('string','null') THEN RETURN FALSE; END IF;
  IF NOT ((b->'supplier') ? 'korAccount') OR jsonb_typeof(b->'supplier'->'korAccount') NOT IN ('string','null') THEN RETURN FALSE; END IF;
  IF NOT ((b->'supplier') ? 'bik') OR jsonb_typeof(b->'supplier'->'bik') NOT IN ('string','null') THEN RETURN FALSE; END IF;
  RETURN TRUE;
END $$;

CREATE OR REPLACE FUNCTION approval_request_financial_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE is_director BOOLEAN; cp "Counterparty"%ROWTYPE;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.type IN ('supplier_advance','client_refund') THEN
      IF NEW.status <> 'pending' THEN RAISE EXCEPTION 'APPROVAL_STATUS_TRANSITION'; END IF;
      IF NEW."projectId" IS NULL OR NEW."entityId" IS DISTINCT FROM NEW."projectId" OR NEW.binding IS NULL
         OR NEW.amount IS NULL OR NEW.amount <= 0 OR NEW."paymentFingerprint" IS NULL
         OR NEW."decidedBy" IS NOT NULL OR NEW."decidedAt" IS NOT NULL
         OR NEW."consumedAt" IS NOT NULL OR NEW."consumedBy" IS NOT NULL OR NEW."consumedCommandKey" IS NOT NULL THEN
        RAISE EXCEPTION 'APPROVAL_BINDING_REQUIRED';
      END IF;
      IF NEW.type = 'supplier_advance' THEN
        IF NEW."counterpartyId" IS NULL THEN RAISE EXCEPTION 'APPROVAL_BINDING_REQUIRED'; END IF;
        IF NOT finance_supplier_binding_valid(NEW.binding, NEW."projectId", NEW."counterpartyId", NEW.amount) THEN RAISE EXCEPTION 'APPROVAL_BINDING_INVALID'; END IF;
        SELECT * INTO cp FROM "Counterparty" WHERE id = NEW."counterpartyId";
        IF NOT FOUND OR cp."deletedAt" IS NOT NULL THEN RAISE EXCEPTION 'APPROVAL_BINDING_INVALID'; END IF;
        IF (NEW.binding->'supplier'->>'name') IS DISTINCT FROM cp.name
           OR (NEW.binding->'supplier'->>'inn') IS DISTINCT FROM cp.inn
           OR (NEW.binding->'supplier'->>'kpp') IS DISTINCT FROM cp.kpp
           OR (NEW.binding->'supplier'->>'bankName') IS DISTINCT FROM cp."bankName"
           OR (NEW.binding->'supplier'->>'bankAccount') IS DISTINCT FROM cp."bankAccount"
           OR (NEW.binding->'supplier'->>'korAccount') IS DISTINCT FROM cp."korAccount"
           OR (NEW.binding->'supplier'->>'bik') IS DISTINCT FROM cp.bik
           OR (NEW.binding->>'paymentRevision')::int IS DISTINCT FROM cp."paymentRevision" THEN
          RAISE EXCEPTION 'APPROVAL_BINDING_INVALID';
        END IF;
      ELSIF NEW.type = 'client_refund' THEN
        IF NEW."counterpartyId" IS NOT NULL THEN RAISE EXCEPTION 'APPROVAL_BINDING_REQUIRED'; END IF;
        IF jsonb_typeof(NEW.binding) <> 'object' OR NEW.binding->>'kind' IS DISTINCT FROM 'client_refund'
           OR NEW.binding->>'projectId' IS DISTINCT FROM NEW."projectId"
           OR NOT (NEW.binding ? 'amountKopecks') OR jsonb_typeof(NEW.binding->'amountKopecks') <> 'number'
           OR (NEW.binding->>'amountKopecks')::numeric IS DISTINCT FROM round(NEW.amount * 100) THEN
          RAISE EXCEPTION 'APPROVAL_BINDING_INVALID';
        END IF;
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.type IN ('supplier_advance','client_refund') THEN RAISE EXCEPTION 'APPROVAL_DELETE_FORBIDDEN'; END IF;
    RETURN OLD;
  END IF;

  -- UPDATE: rows that are legacy on both sides are not governed by these rules.
  IF OLD.type NOT IN ('supplier_advance','client_refund') AND NEW.type NOT IN ('supplier_advance','client_refund') THEN
    RETURN NEW;
  END IF;

  IF NEW.id <> OLD.id OR NEW.type <> OLD.type OR NEW."entityId" IS DISTINCT FROM OLD."entityId"
     OR NEW."projectId" IS DISTINCT FROM OLD."projectId" OR NEW."counterpartyId" IS DISTINCT FROM OLD."counterpartyId"
     OR NEW."requestedBy" <> OLD."requestedBy" OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW."paymentFingerprint" IS DISTINCT FROM OLD."paymentFingerprint" OR NEW.binding IS DISTINCT FROM OLD.binding
     OR NEW."requestedAt" <> OLD."requestedAt" THEN
    RAISE EXCEPTION 'APPROVAL_BINDING_IMMUTABLE';
  END IF;

  IF NEW.status <> OLD.status THEN
    IF NOT ((OLD.status = 'pending' AND NEW.status IN ('approved','rejected','revoked'))
         OR (OLD.status = 'approved' AND NEW.status IN ('consumed','revoked'))) THEN
      RAISE EXCEPTION 'APPROVAL_STATUS_TRANSITION';
    END IF;
  END IF;

  -- Terminal financial approvals are fully immutable (including comment).
  IF OLD.status IN ('rejected','revoked','consumed') THEN RAISE EXCEPTION 'APPROVAL_TERMINAL_IMMUTABLE'; END IF;

  IF OLD."decidedBy" IS NOT NULL AND NEW."decidedBy" IS DISTINCT FROM OLD."decidedBy" THEN RAISE EXCEPTION 'APPROVAL_DECIDER_IMMUTABLE'; END IF;
  IF OLD."decidedAt" IS NOT NULL AND NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt" THEN RAISE EXCEPTION 'APPROVAL_DECIDER_IMMUTABLE'; END IF;

  -- R02: valid field combination for EVERY resulting state, not only on a status transition.
  IF NEW.status = 'pending' THEN
    IF NEW."decidedBy" IS NOT NULL OR NEW."decidedAt" IS NOT NULL OR NEW."consumedAt" IS NOT NULL OR NEW."consumedBy" IS NOT NULL OR NEW."consumedCommandKey" IS NOT NULL THEN
      RAISE EXCEPTION 'APPROVAL_STATUS_FIELDS';
    END IF;
  ELSIF NEW.status IN ('approved','rejected') THEN
    IF NEW."decidedBy" IS NULL OR NEW."decidedAt" IS NULL THEN RAISE EXCEPTION 'APPROVAL_DECIDER_REQUIRED'; END IF;
    IF NEW."consumedAt" IS NOT NULL OR NEW."consumedBy" IS NOT NULL OR NEW."consumedCommandKey" IS NOT NULL THEN RAISE EXCEPTION 'APPROVAL_CONSUMPTION_INVALID'; END IF;
    IF NEW."decidedBy" = NEW."requestedBy" THEN RAISE EXCEPTION 'APPROVAL_SELF_DECISION'; END IF;
    SELECT EXISTS (
      SELECT 1 FROM "User" u JOIN "UserRole" ur ON ur."userId" = u.id JOIN "Role" r ON r.id = ur."roleId"
      WHERE u.id = NEW."decidedBy" AND u."isActive" AND u."deletedAt" IS NULL AND r.code = 'director'
    ) INTO is_director;
    IF NOT is_director THEN RAISE EXCEPTION 'APPROVAL_DECIDER_INVALID'; END IF;
  ELSIF NEW.status = 'revoked' THEN
    IF NEW."consumedAt" IS NOT NULL OR NEW."consumedBy" IS NOT NULL OR NEW."consumedCommandKey" IS NOT NULL THEN RAISE EXCEPTION 'APPROVAL_CONSUMPTION_INVALID'; END IF;
    IF (NEW."decidedBy" IS NULL) <> (NEW."decidedAt" IS NULL) THEN RAISE EXCEPTION 'APPROVAL_STATUS_FIELDS'; END IF;
  ELSIF NEW.status = 'consumed' THEN
    IF NEW."decidedBy" IS NULL OR NEW."decidedAt" IS NULL THEN RAISE EXCEPTION 'APPROVAL_DECIDER_REQUIRED'; END IF;
    IF NEW."consumedAt" IS NULL OR NEW."consumedBy" IS NULL OR NEW."consumedCommandKey" IS NULL THEN RAISE EXCEPTION 'APPROVAL_CONSUMPTION_INVALID'; END IF;
    IF NEW."consumedBy" = NEW."decidedBy" THEN RAISE EXCEPTION 'APPROVAL_SEPARATION'; END IF;
    IF NEW."decidedBy" = NEW."requestedBy" THEN RAISE EXCEPTION 'APPROVAL_SELF_DECISION'; END IF;
    -- R04: the approver must STILL be an active director at consumption (fresh DB authority).
    SELECT EXISTS (
      SELECT 1 FROM "User" u JOIN "UserRole" ur ON ur."userId" = u.id JOIN "Role" r ON r.id = ur."roleId"
      WHERE u.id = NEW."decidedBy" AND u."isActive" AND u."deletedAt" IS NULL AND r.code = 'director'
    ) INTO is_director;
    IF NOT is_director THEN RAISE EXCEPTION 'APPROVAL_DECIDER_INVALID'; END IF;
  END IF;

  RETURN NEW;
END $$;

-- Deferred guard A (updated): null-safe binding/requisites checks and commit-time approver authority.
CREATE OR REPLACE FUNCTION approval_consumption_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cmd "FinancialCommand"%ROWTYPE; tx_row "Transaction"%ROWTYPE; doc "FinanceCashDocument"%ROWTYPE; fc "FinanceCredit"%ROWTYPE;
        cp "Counterparty"%ROWTYPE; rev INTEGER; expected_type TEXT; is_director BOOLEAN;
BEGIN
  IF NEW.type NOT IN ('supplier_advance','client_refund') OR NEW.status <> 'consumed' THEN RETURN NULL; END IF;

  -- R04 at COMMIT: concurrent/direct-DML role revocation must not allow posting with a stale approver.
  SELECT EXISTS (
    SELECT 1 FROM "User" u JOIN "UserRole" ur ON ur."userId" = u.id JOIN "Role" r ON r.id = ur."roleId"
    WHERE u.id = NEW."decidedBy" AND u."isActive" AND u."deletedAt" IS NULL AND r.code = 'director'
  ) INTO is_director;
  IF NOT is_director THEN RAISE EXCEPTION 'APPROVAL_DECIDER_INVALID'; END IF;

  SELECT * INTO cmd FROM "FinancialCommand" WHERE "idempotencyKey" = NEW."consumedCommandKey";
  expected_type := CASE NEW.type WHEN 'supplier_advance' THEN 'SUPPLIER_ADVANCE' ELSE 'CLIENT_REFUND' END;
  IF NOT FOUND OR cmd.status IS DISTINCT FROM 'POSTED' OR cmd."actorId" IS DISTINCT FROM NEW."consumedBy"
     OR cmd."projectId" IS DISTINCT FROM NEW."projectId" OR cmd."commandType" IS DISTINCT FROM expected_type
     OR cmd."resultJson" IS NULL OR cmd."resultJson"->>'approvalId' IS DISTINCT FROM NEW.id THEN
    RAISE EXCEPTION 'APPROVAL_CONSUMPTION_MISMATCH';
  END IF;

  IF NEW.type = 'supplier_advance' THEN
    IF NEW.binding IS NULL OR NOT finance_supplier_binding_valid(NEW.binding, NEW."projectId", NEW."counterpartyId", NEW.amount) THEN
      RAISE EXCEPTION 'APPROVAL_BINDING_INVALID';
    END IF;
    SELECT * INTO cp FROM "Counterparty" WHERE id = NEW."counterpartyId";
    IF NOT FOUND OR cp."deletedAt" IS NOT NULL THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
    IF (NEW.binding->'supplier'->>'name') IS DISTINCT FROM cp.name
       OR (NEW.binding->'supplier'->>'inn') IS DISTINCT FROM cp.inn
       OR (NEW.binding->'supplier'->>'kpp') IS DISTINCT FROM cp.kpp
       OR (NEW.binding->'supplier'->>'bankName') IS DISTINCT FROM cp."bankName"
       OR (NEW.binding->'supplier'->>'bankAccount') IS DISTINCT FROM cp."bankAccount"
       OR (NEW.binding->'supplier'->>'korAccount') IS DISTINCT FROM cp."korAccount"
       OR (NEW.binding->'supplier'->>'bik') IS DISTINCT FROM cp.bik
       OR (NEW.binding->>'paymentRevision')::int IS DISTINCT FROM cp."paymentRevision" THEN
      RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH';
    END IF;

    SELECT * INTO tx_row FROM "Transaction" WHERE id = cmd."resultId";
    IF NOT FOUND OR tx_row.source IS DISTINCT FROM 'supplier_advance' OR tx_row.type IS DISTINCT FROM 'expense'
       OR tx_row.status IS DISTINCT FROM 'confirmed' OR tx_row."deletedAt" IS NOT NULL
       OR tx_row."projectId" IS DISTINCT FROM NEW."projectId" OR tx_row."counterpartyId" IS DISTINCT FROM NEW."counterpartyId" THEN
      RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH';
    END IF;
    IF NEW.binding->>'projectId' IS DISTINCT FROM NEW."projectId"
       OR NEW.binding->>'counterpartyId' IS DISTINCT FROM NEW."counterpartyId"
       OR round(tx_row.amount * 100)::bigint IS DISTINCT FROM (NEW.binding->>'amountKopecks')::bigint
       OR NEW.amount IS DISTINCT FROM tx_row.amount THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
    SELECT * INTO doc FROM "FinanceCashDocument" WHERE "transactionId" = tx_row.id;
    IF NOT FOUND OR doc.kind IS DISTINCT FROM 'SUPPLIER_ADVANCE' OR doc."amountKopecks" IS DISTINCT FROM round(tx_row.amount * 100)::bigint
       OR doc."commandKey" IS DISTINCT FROM cmd."idempotencyKey" OR doc."projectId" IS DISTINCT FROM NEW."projectId"
       OR doc."counterpartyId" IS DISTINCT FROM NEW."counterpartyId" THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
    SELECT * INTO fc FROM "FinanceCredit" WHERE "sourceCashDocumentId" = doc.id;
    IF NOT FOUND OR fc.kind IS DISTINCT FROM 'SUPPLIER_ADVANCE' OR fc."projectId" IS DISTINCT FROM NEW."projectId"
       OR fc."counterpartyId" IS DISTINCT FROM NEW."counterpartyId" OR fc."originalKopecks" IS DISTINCT FROM doc."amountKopecks" THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
  ELSE
    IF NEW.binding IS NULL OR jsonb_typeof(NEW.binding) <> 'object' OR NOT (NEW.binding ? 'amountKopecks') THEN RAISE EXCEPTION 'APPROVAL_BINDING_INVALID'; END IF;
    SELECT * INTO doc FROM "FinanceCashDocument" WHERE "commandKey" = cmd."idempotencyKey" AND kind = 'CLIENT_REFUND';
    IF NOT FOUND OR doc."amountKopecks" IS DISTINCT FROM (NEW.binding->>'amountKopecks')::bigint
       OR doc."projectId" IS DISTINCT FROM NEW."projectId" OR doc."counterpartyId" IS NOT NULL THEN RAISE EXCEPTION 'APPROVAL_BINDING_MISMATCH'; END IF;
  END IF;
  RETURN NULL;
END $$;

-- R03: TRUNCATE of financial approvals is forbidden while any protected approval exists.
CREATE FUNCTION approval_request_no_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "ApprovalRequest" WHERE type IN ('supplier_advance','client_refund')) THEN
    RAISE EXCEPTION 'APPROVAL_TRUNCATE_FORBIDDEN';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER approval_request_no_truncate BEFORE TRUNCATE ON "ApprovalRequest"
FOR EACH STATEMENT EXECUTE FUNCTION approval_request_no_truncate();
