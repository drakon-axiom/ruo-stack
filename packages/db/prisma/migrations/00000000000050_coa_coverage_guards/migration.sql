CREATE FUNCTION protect_coa_coverage() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM coa_revision r JOIN coa_document d ON d.id=r.document_id WHERE r.id=NEW.revision_id AND d.product_id=NEW.product_id) THEN RAISE EXCEPTION 'Certificate must belong to coverage product'; END IF;
 IF NEW.physical_lot_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM product_lot l WHERE l.id=NEW.physical_lot_id AND l.product_id=NEW.product_id) THEN RAISE EXCEPTION 'Physical lot must belong to coverage product'; END IF;
 IF TG_OP='UPDATE' AND (NEW.product_id IS DISTINCT FROM OLD.product_id OR NEW.physical_lot_id IS DISTINCT FROM OLD.physical_lot_id OR NEW.internal_reference IS DISTINCT FROM OLD.internal_reference) THEN RAISE EXCEPTION 'Coverage identity is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER coa_coverage_guard BEFORE INSERT OR UPDATE ON coa_coverage_batch FOR EACH ROW EXECUTE FUNCTION protect_coa_coverage();
REVOKE ALL ON FUNCTION protect_coa_coverage() FROM PUBLIC;
CREATE FUNCTION protect_coa_title() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.object_key IS NOT NULL AND NEW.title IS DISTINCT FROM OLD.title THEN RAISE EXCEPTION 'Finalized certificate title is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER coa_title_guard BEFORE UPDATE ON coa_revision FOR EACH ROW EXECUTE FUNCTION protect_coa_title();
REVOKE ALL ON FUNCTION protect_coa_title() FROM PUBLIC;
