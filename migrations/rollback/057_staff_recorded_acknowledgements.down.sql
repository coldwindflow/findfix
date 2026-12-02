-- Refuses to run while staff-recorded confirmations exist: their evidence notes would be lost (export the audit log first).
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM jobs WHERE arrival_ack_method='STAFF_RECORDED' OR acceptance_method='STAFF_RECORDED') THEN RAISE EXCEPTION 'STAFF_RECORDED_CONFIRMATIONS_PRESENT'; END IF;
END $$;
ALTER TABLE jobs DROP CONSTRAINT jobs_staff_recorded_note;
ALTER TABLE jobs DROP COLUMN arrival_ack_method, DROP COLUMN arrival_ack_note, DROP COLUMN acceptance_method, DROP COLUMN acceptance_note, DROP COLUMN accepted_by, DROP COLUMN accepted_at;
DELETE FROM schema_migrations WHERE name LIKE '057%';
