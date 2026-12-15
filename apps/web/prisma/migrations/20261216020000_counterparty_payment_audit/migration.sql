-- Capture payment-identity changes even when a write bypasses the repository.
-- A transaction-local actor is supplied by the authenticated application.
-- Direct database changes deliberately have a null actor.
CREATE FUNCTION audit_counterparty_payment_revision() RETURNS trigger AS $$
DECLARE
  actor TEXT := NULLIF(current_setting('crm.actor_id', true), '');
  changed_fields JSONB;
  before_values JSONB;
  after_values JSONB;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."paymentRevision" = OLD."paymentRevision" THEN
    RETURN NEW;
  END IF;

  -- Do not copy complete bank account or tax numbers into the general audit log.
  after_values := jsonb_build_object(
    'inn', CASE WHEN NEW."inn" IS NULL THEN NULL ELSE '***' || right(NEW."inn", 4) END,
    'kpp', CASE WHEN NEW."kpp" IS NULL THEN NULL ELSE '***' || right(NEW."kpp", 4) END,
    'bankAccount', CASE WHEN NEW."bankAccount" IS NULL THEN NULL ELSE '***' || right(NEW."bankAccount", 4) END,
    'korAccount', CASE WHEN NEW."korAccount" IS NULL THEN NULL ELSE '***' || right(NEW."korAccount", 4) END,
    'bik', CASE WHEN NEW."bik" IS NULL THEN NULL ELSE '***' || right(NEW."bik", 4) END,
    'archived', NEW."deletedAt" IS NOT NULL,
    'revision', NEW."paymentRevision"
  );
  IF TG_OP = 'UPDATE' THEN
    before_values := jsonb_build_object(
      'inn', CASE WHEN OLD."inn" IS NULL THEN NULL ELSE '***' || right(OLD."inn", 4) END,
      'kpp', CASE WHEN OLD."kpp" IS NULL THEN NULL ELSE '***' || right(OLD."kpp", 4) END,
      'bankAccount', CASE WHEN OLD."bankAccount" IS NULL THEN NULL ELSE '***' || right(OLD."bankAccount", 4) END,
      'korAccount', CASE WHEN OLD."korAccount" IS NULL THEN NULL ELSE '***' || right(OLD."korAccount", 4) END,
      'bik', CASE WHEN OLD."bik" IS NULL THEN NULL ELSE '***' || right(OLD."bik", 4) END,
      'archived', OLD."deletedAt" IS NOT NULL,
      'revision', OLD."paymentRevision"
    );
    SELECT coalesce(jsonb_agg(field ORDER BY field), '[]'::jsonb) INTO changed_fields
    FROM (VALUES
      ('name', NEW."name" IS DISTINCT FROM OLD."name"),
      ('inn', NEW."inn" IS DISTINCT FROM OLD."inn"),
      ('kpp', NEW."kpp" IS DISTINCT FROM OLD."kpp"),
      ('bankName', NEW."bankName" IS DISTINCT FROM OLD."bankName"),
      ('bankAccount', NEW."bankAccount" IS DISTINCT FROM OLD."bankAccount"),
      ('korAccount', NEW."korAccount" IS DISTINCT FROM OLD."korAccount"),
      ('bik', NEW."bik" IS DISTINCT FROM OLD."bik"),
      ('deletedAt', NEW."deletedAt" IS DISTINCT FROM OLD."deletedAt")
    ) AS fields(field, changed) WHERE changed;
  ELSE
    changed_fields := '["created"]'::jsonb;
  END IF;
  INSERT INTO "AuditLog" ("id","userId","entityType","entityId","action","changes","metadata")
  VALUES (
    gen_random_uuid()::text, actor, 'counterparty', NEW."id",
    CASE WHEN TG_OP = 'INSERT' THEN 'payment_identity_created' ELSE 'payment_identity_changed' END,
    jsonb_build_object('fields', changed_fields, 'before', before_values, 'after', after_values),
    jsonb_build_object('source', CASE WHEN actor IS NULL THEN 'database' ELSE 'application' END)
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER counterparty_payment_audit AFTER INSERT OR UPDATE ON "Counterparty"
FOR EACH ROW EXECUTE FUNCTION audit_counterparty_payment_revision();
