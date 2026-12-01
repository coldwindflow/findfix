-- Refuses to run while rows of the new kinds exist: they must be exported or erased first (nothing is silently deleted or re-labelled).
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM waitlist_entries WHERE kind IN ('CORPORATE_CUSTOMER','CONSUMER')) THEN RAISE EXCEPTION 'WAITLIST_NEW_KINDS_PRESENT'; END IF;
END $$;
ALTER TABLE waitlist_entries DROP CONSTRAINT waitlist_entries_kind_check;
ALTER TABLE waitlist_entries ADD CONSTRAINT waitlist_entries_kind_check CHECK(kind IN ('TECHNICIAN','BUSINESS'));
DELETE FROM schema_migrations WHERE name LIKE '056%';
