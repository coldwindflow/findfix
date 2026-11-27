-- Rollback for 020. Refuses if any job already uses a channel the old constraint cannot hold.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM jobs WHERE source IN ('FINDFIX_MANAGED','JOB_EXCHANGE')) OR EXISTS(SELECT 1 FROM jobs WHERE legacy_source IS NOT NULL) THEN
  RAISE EXCEPTION 'DOC-002-F1 rollback refused: jobs already use the new channels or hold a legacy_source';
 END IF;
END $$;
DROP TRIGGER jobs_source_guard_upd ON jobs;
DROP TRIGGER jobs_source_guard_ins ON jobs;
DROP FUNCTION jobs_source_guard();
DROP TABLE tenant_channels;
ALTER TABLE jobs DROP CONSTRAINT jobs_own_no_marketplace_fee;
ALTER TABLE jobs DROP CONSTRAINT jobs_source_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_source_check CHECK(source IN ('OWN','MARKETPLACE','REFERRAL'));
ALTER TABLE jobs DROP COLUMN legacy_source;
DELETE FROM schema_migrations WHERE name='020_job_source_integrity.sql';
