-- Financial evidence is protected below the HTTP layer.
CREATE FUNCTION protect_linked_financial_transaction() RETURNS trigger AS $$
BEGIN
  IF OLD."source" <> 'manual' OR OLD."invoiceId" IS NOT NULL OR OLD."paymentType" IS NOT NULL OR OLD."externalId" IS NOT NULL
     OR EXISTS(SELECT 1 FROM "ProjectPayment" WHERE "transactionId"=OLD.id) THEN
    RAISE EXCEPTION 'transaction: linked financial evidence is immutable' USING ERRCODE='23503';
  END IF;
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'transaction: physical deletion forbidden' USING ERRCODE='23503';
  END IF;
  IF OLD."deletedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'transaction: deleted evidence is immutable' USING ERRCODE='23503';
  END IF;
  IF NEW."source" IS DISTINCT FROM OLD."source" OR NEW."invoiceId" IS DISTINCT FROM OLD."invoiceId"
     OR NEW."paymentType" IS DISTINCT FROM OLD."paymentType" OR NEW."externalId" IS DISTINCT FROM OLD."externalId"
     OR NEW."createdBy" IS DISTINCT FROM OLD."createdBy" THEN
    RAISE EXCEPTION 'transaction: immutable provenance' USING ERRCODE='23503';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER linked_financial_transaction_integrity BEFORE UPDATE OR DELETE ON "Transaction"
FOR EACH ROW EXECUTE FUNCTION protect_linked_financial_transaction();

CREATE FUNCTION protect_designer_bonus() RETURNS trigger AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.status='paid' THEN RAISE EXCEPTION 'bonus: paid evidence is immutable' USING ERRCODE='23503'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='UPDATE' AND (OLD.status='paid' OR NEW."projectId" IS DISTINCT FROM OLD."projectId") THEN
    RAISE EXCEPTION 'bonus: immutable payment or project' USING ERRCODE='23503';
  END IF;
  IF NEW.status NOT IN ('pending','paid') OR NEW.amount<0 OR NOT(NEW.percent>=0 AND NEW.percent<=1)
     OR (NEW.status='paid' AND NEW."paidAt" IS NULL) OR (NEW.status='pending' AND NEW."paidAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'bonus: invalid state' USING ERRCODE='23503';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER designer_bonus_integrity BEFORE INSERT OR UPDATE OR DELETE ON "DesignerBonus"
FOR EACH ROW EXECUTE FUNCTION protect_designer_bonus();
