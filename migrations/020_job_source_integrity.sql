-- DOC-002-F1: job-source integrity (canonical intake channels).
-- Stops, rather than guessing, if legacy REFERRAL rows exist: a REFERRAL is not
-- blindly mapped to JOB_EXCHANGE; a human must decide each mapping.
DO $$ DECLARE n integer; BEGIN
 SELECT count(*) INTO n FROM jobs WHERE source='REFERRAL';
 IF n>0 THEN RAISE EXCEPTION 'DOC-002-F1: % legacy REFERRAL job(s) need an explicit mapping decision; migration stopped',n; END IF;
END $$;

ALTER TABLE jobs ADD COLUMN legacy_source text CHECK(legacy_source IS NULL OR legacy_source='REFERRAL');
ALTER TABLE jobs DROP CONSTRAINT jobs_source_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_source_check CHECK(source IN ('OWN','MARKETPLACE','FINDFIX_MANAGED','JOB_EXCHANGE'));
-- Kept in addition to the existing universal zero-fee check so the OWN exemption survives any future relaxation.
ALTER TABLE jobs ADD CONSTRAINT jobs_own_no_marketplace_fee CHECK(source<>'OWN' OR marketplace_fee_satang=0);

-- Platform-controlled activation. OWN is always active; other channels need a row written by the platform operator.
-- The runtime role gets SELECT only, so tenant staff cannot activate a channel.
CREATE TABLE tenant_channels (
 tenant_id uuid NOT NULL REFERENCES tenants(id),
 channel text NOT NULL CHECK(channel IN ('MARKETPLACE','FINDFIX_MANAGED','JOB_EXCHANGE')),
 active boolean NOT NULL DEFAULT false,
 activated_by text NOT NULL DEFAULT current_user,
 reason text NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,channel)
);
ALTER TABLE tenant_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_channels FORCE ROW LEVEL SECURITY;
CREATE POLICY read_scope ON tenant_channels FOR SELECT USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='user');

CREATE FUNCTION jobs_source_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.source IS DISTINCT FROM OLD.source OR NEW.legacy_source IS DISTINCT FROM OLD.legacy_source THEN
   RAISE EXCEPTION 'JOB_SOURCE_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
 END IF;
 IF NEW.source<>'OWN' AND NOT EXISTS(SELECT 1 FROM tenant_channels WHERE tenant_id=NEW.tenant_id AND channel=NEW.source AND active) THEN
  RAISE EXCEPTION 'CHANNEL_INACTIVE' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER jobs_source_guard_ins BEFORE INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION jobs_source_guard();
CREATE TRIGGER jobs_source_guard_upd BEFORE UPDATE OF source,legacy_source ON jobs FOR EACH ROW EXECUTE FUNCTION jobs_source_guard();
