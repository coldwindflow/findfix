-- Rollback for 030. Removes branch scoping, leave and holidays: take a verified backup first.
DROP TABLE leave_requests, holidays, membership_branches, branch_regions, branch_services;
DROP FUNCTION leave_requests_guard();
ALTER TABLE work_days DROP COLUMN leave_request_id;
DROP TRIGGER jobs_branch_sync ON jobs;
DROP FUNCTION jobs_branch_sync();
DROP INDEX jobs_branch;
ALTER TABLE jobs DROP CONSTRAINT jobs_branch_fk;
ALTER TABLE jobs DROP COLUMN branch_id;
ALTER TABLE branches DROP COLUMN phone, DROP COLUMN active;
DELETE FROM schema_migrations WHERE name='030_branches_workforce.sql';
