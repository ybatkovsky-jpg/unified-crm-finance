-- Preserve category semantics and history, including direct application writes.
CREATE FUNCTION protect_category_integrity() RETURNS trigger AS $$
DECLARE parent_row RECORD; has_refs BOOLEAN; cyclic BOOLEAN;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('crm-category-tree'));
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'category: physical deletion forbidden' USING ERRCODE='23503';
  END IF;
  IF NEW."type" NOT IN ('income','expense') OR length(trim(NEW."name"))=0 THEN
    RAISE EXCEPTION 'category: invalid type or name' USING ERRCODE='23503';
  END IF;
  IF TG_OP='UPDATE' THEN
    IF NEW."type" IS DISTINCT FROM OLD."type" OR (OLD."isActive" AND NOT NEW."isActive") THEN
      SELECT EXISTS(SELECT 1 FROM "Budget" WHERE "categoryId"=OLD."id") OR
             EXISTS(SELECT 1 FROM "Transaction" WHERE "categoryId"=OLD."id")
      INTO has_refs;
      IF has_refs THEN RAISE EXCEPTION 'category: financial references exist' USING ERRCODE='23503'; END IF;
      IF EXISTS(SELECT 1 FROM "Category" WHERE "parentId"=OLD."id" AND ("isActive" OR NEW."type" IS DISTINCT FROM OLD."type")) THEN
        RAISE EXCEPTION 'category: dependent categories exist' USING ERRCODE='23503';
      END IF;
    END IF;
  END IF;
  IF NEW."parentId" IS NOT NULL THEN
    SELECT "type","isActive" INTO parent_row FROM "Category" WHERE "id"=NEW."parentId";
    IF NOT FOUND OR parent_row."type"<>NEW."type" OR (NEW."isActive" AND NOT parent_row."isActive") THEN
      RAISE EXCEPTION 'category: incompatible parent' USING ERRCODE='23503';
    END IF;
    WITH RECURSIVE ancestors(id,"parentId") AS (
      SELECT id,"parentId" FROM "Category" WHERE id=NEW."parentId"
      UNION SELECT c.id,c."parentId" FROM "Category" c JOIN ancestors a ON c.id=a."parentId"
    ) SELECT EXISTS(SELECT 1 FROM ancestors WHERE id=NEW.id) INTO cyclic;
    IF NEW."parentId"=NEW.id OR cyclic THEN
      RAISE EXCEPTION 'category: cycle' USING ERRCODE='23503';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER category_integrity BEFORE INSERT OR UPDATE OR DELETE ON "Category"
FOR EACH ROW EXECUTE FUNCTION protect_category_integrity();

CREATE FUNCTION require_financial_category() RETURNS trigger AS $$
DECLARE cat RECORD;
BEGIN
  SELECT "type","isActive" INTO cat FROM "Category" WHERE "id"=NEW."categoryId" FOR SHARE;
  IF NOT FOUND OR NOT cat."isActive" THEN RAISE EXCEPTION 'category: inactive or missing' USING ERRCODE='23503'; END IF;
  IF TG_TABLE_NAME='Transaction' THEN
    IF cat."type"<>NEW."type" THEN RAISE EXCEPTION 'category: direction mismatch' USING ERRCODE='23503'; END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER transaction_category_integrity BEFORE INSERT OR UPDATE OF "categoryId","type" ON "Transaction"
FOR EACH ROW EXECUTE FUNCTION require_financial_category();
CREATE TRIGGER budget_category_integrity BEFORE INSERT OR UPDATE OF "categoryId" ON "Budget"
FOR EACH ROW EXECUTE FUNCTION require_financial_category();
