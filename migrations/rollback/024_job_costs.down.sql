-- Rollback for 024. Destroys cost and compensation records: take a verified backup first (scripts/backup.js).
DROP TABLE compensation_records, job_costs;
DROP FUNCTION costs_reversal_guard();
DELETE FROM schema_migrations WHERE name='024_job_costs.sql';
