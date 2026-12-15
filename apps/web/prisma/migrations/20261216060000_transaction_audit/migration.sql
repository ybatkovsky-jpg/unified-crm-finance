-- Capture all postings and manual corrections atomically, even direct SQL changes.
CREATE FUNCTION audit_financial_transaction() RETURNS trigger AS $$
DECLARE actor TEXT; why TEXT; verb TEXT; before_row JSONB; after_row JSONB;
BEGIN
  actor := NULLIF(current_setting('crm.actor_id',true),'');
  why := NULLIF(current_setting('crm.correction_reason',true),'');
  after_row := to_jsonb(NEW) - ARRAY['fileIds','updatedAt'];
  IF TG_OP='INSERT' THEN
    verb := 'create';
    before_row := NULL;
    actor := COALESCE(actor,NEW."createdBy");
  ELSE
    before_row := to_jsonb(OLD) - ARRAY['fileIds','updatedAt'];
    IF before_row=after_row THEN RETURN NEW; END IF;
    verb := CASE WHEN OLD."deletedAt" IS NULL AND NEW."deletedAt" IS NOT NULL THEN 'soft_delete' ELSE 'update' END;
  END IF;
  INSERT INTO "AuditLog" ("id","userId","entityType","entityId","action","changes","metadata","createdAt")
  VALUES(gen_random_uuid()::text,actor,'transaction',NEW.id,verb,jsonb_build_object('before',before_row,'after',after_row),
    jsonb_build_object('reason',why,'source',CASE WHEN TG_OP='UPDATE' AND actor IS NULL THEN 'database' ELSE 'recorded' END),now());
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER financial_transaction_audit AFTER INSERT OR UPDATE ON "Transaction"
FOR EACH ROW EXECUTE FUNCTION audit_financial_transaction();
-- Audit history is append-only for ordinary DML. Privileged DBA/restore can still bypass triggers.
CREATE FUNCTION reject_audit_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit: append-only evidence' USING ERRCODE='23503';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON "AuditLog"
FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation();
