-- Do not manufacture evidence for legacy approvals: null requires a new approval.
ALTER TABLE "ApprovalRequest" ADD COLUMN "paymentFingerprint" TEXT;
ALTER TABLE "Counterparty" ADD COLUMN "paymentRevision" INTEGER NOT NULL DEFAULT 0;

-- A change followed by a change back must not restore an old approval.
CREATE FUNCTION bump_counterparty_payment_revision() RETURNS trigger AS $$
BEGIN
  IF ROW(NEW."name", NEW."inn", NEW."kpp", NEW."bankName", NEW."bankAccount", NEW."korAccount", NEW."bik", NEW."deletedAt")
     IS DISTINCT FROM
     ROW(OLD."name", OLD."inn", OLD."kpp", OLD."bankName", OLD."bankAccount", OLD."korAccount", OLD."bik", OLD."deletedAt")
  THEN
    NEW."paymentRevision" := OLD."paymentRevision" + 1;
  ELSE
    NEW."paymentRevision" := OLD."paymentRevision";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER counterparty_payment_revision BEFORE UPDATE ON "Counterparty"
FOR EACH ROW EXECUTE FUNCTION bump_counterparty_payment_revision();
