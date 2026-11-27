-- Rollback for 026. Refuses when repeat bookings exist (their rebook_of link would be lost); take a verified backup first.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM jobs WHERE rebook_of IS NOT NULL) THEN RAISE EXCEPTION 'DOC-M02-H rollback refused: repeat-booking links exist'; END IF;
END $$;
DROP TABLE service_schedules, service_recurrence_rules;
DROP FUNCTION valid_reminder_offsets(integer[]);
DROP FUNCTION service_schedules_guard();
DROP TRIGGER jobs_rebook_guard ON jobs;
DROP FUNCTION jobs_rebook_guard();
DROP INDEX jobs_rebook;
ALTER TABLE jobs DROP CONSTRAINT jobs_rebook_fk;
ALTER TABLE jobs DROP COLUMN rebook_of;
ALTER TABLE finance_settings DROP COLUMN quote_follow_up_days;
DELETE FROM schema_migrations WHERE name='026_retention.sql';
