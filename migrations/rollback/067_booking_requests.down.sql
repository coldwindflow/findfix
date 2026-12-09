-- Rolls back 067 (booking requests, overlap override, dispatch mode, Marketplace self-publication). NOT a recovery path for a database in
-- use: recovery is a restore of the pre-deployment backup. Refuses while data created under 067 exists (open or decided requests, override
-- allocations, non-default shop booking settings, self-published profiles, publication consents), unless the operator sets
-- findfix.rollback_confirm_data_loss='yes' in the same session; then requests still open are cancelled and their holds released.
DO $$ BEGIN
 IF (EXISTS(SELECT 1 FROM jobs WHERE state='REQUESTED' OR request_status IS NOT NULL OR intake_channel IS NOT NULL)
     OR EXISTS(SELECT 1 FROM allocations WHERE overlap_override OR hold)
     OR EXISTS(SELECT 1 FROM tenants WHERE dispatch_mode<>'AUTO' OR request_response_hours<>24)
     OR EXISTS(SELECT 1 FROM public_profiles WHERE publish_basis IS NOT NULL)
     OR EXISTS(SELECT 1 FROM marketplace_publication_consents))
    AND current_setting('findfix.rollback_confirm_data_loss', true) IS DISTINCT FROM 'yes' THEN
  RAISE EXCEPTION 'ROLLBACK_WOULD_DELETE_DATA: restore the pre-deployment backup instead';
 END IF;
END $$;
DROP FUNCTION IF EXISTS public.marketplace_self_publish(text);
DROP POLICY IF EXISTS selfpub_insert ON provider_events;
DROP POLICY IF EXISTS selfpub_insert ON profile_moderation_events;
DROP POLICY IF EXISTS selfpub_update ON public_profiles;
DROP POLICY IF EXISTS selfpub_update ON provider_profiles;
REVOKE INSERT ON profile_moderation_events,provider_events FROM findfix_authz;
REVOKE UPDATE ON public_profiles,provider_profiles FROM findfix_authz;
-- provider_profiles_guard: the 037 definition
CREATE OR REPLACE FUNCTION provider_profiles_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE plat boolean:=COALESCE(public.platform_role()='admin',false);
BEGIN
 IF NEW.kind<>OLD.kind OR NEW.owner_tenant_id IS DISTINCT FROM OLD.owner_tenant_id OR NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN RAISE EXCEPTION 'PROVIDER_OWNER_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF NOT plat THEN
  IF NEW.verification IS DISTINCT FROM OLD.verification AND NOT (OLD.verification IN ('UNVERIFIED','REJECTED') AND NEW.verification='PENDING_REVIEW') THEN RAISE EXCEPTION 'PROVIDER_VERIFICATION_FORBIDDEN' USING ERRCODE='23514'; END IF;
  IF NEW.verification_method IS DISTINCT FROM OLD.verification_method OR NEW.verified_by IS DISTINCT FROM OLD.verified_by OR NEW.verified_at IS DISTINCT FROM OLD.verified_at THEN RAISE EXCEPTION 'PROVIDER_VERIFICATION_FORBIDDEN' USING ERRCODE='23514'; END IF;
  IF NEW.participation IS DISTINCT FROM OLD.participation AND NOT ((OLD.participation='DRAFT' AND NEW.participation='SUBMITTED') OR (OLD.participation IN ('ACTIVE','SUBMITTED','DRAFT') AND NEW.participation='WITHDRAWN')) THEN RAISE EXCEPTION 'PROVIDER_PARTICIPATION_FORBIDDEN' USING ERRCODE='23514'; END IF;
  IF OLD.participation='SUSPENDED' AND NEW.participation<>'SUSPENDED' THEN RAISE EXCEPTION 'PROVIDER_PARTICIPATION_FORBIDDEN' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.verification='VERIFIED' AND (OLD.verification<>'VERIFIED' OR NEW.verification_method IS DISTINCT FROM OLD.verification_method) THEN
  IF NEW.verification_method='MANUAL_REVIEW' AND NOT COALESCE((SELECT value='true'::jsonb FROM public.platform_settings WHERE key='kyc_process_approved'),false) THEN RAISE EXCEPTION 'VERIFICATION_PROCESS_NOT_APPROVED' USING ERRCODE='23514'; END IF;
  IF NEW.verification_method='SYNTHETIC_FIXTURE' AND NOT COALESCE((SELECT value='true'::jsonb FROM public.platform_settings WHERE key='synthetic_verification_allowed'),false) THEN RAISE EXCEPTION 'SYNTHETIC_VERIFICATION_DISABLED' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.participation='ACTIVE' AND OLD.participation<>'ACTIVE' AND NOT plat THEN RAISE EXCEPTION 'PROVIDER_PARTICIPATION_FORBIDDEN' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
-- Self-published profiles return to the moderator queue (the 051 rule needs a reviewer for PUBLISHED).
UPDATE public_profiles SET status='PENDING_REVIEW',updated_at=now() WHERE status='PUBLISHED' AND reviewed_by IS NULL;
ALTER TABLE public_profiles DROP CONSTRAINT public_profiles_publish_basis;
ALTER TABLE public_profiles ADD CONSTRAINT public_profiles_check CHECK(status<>'PUBLISHED' OR (published_at IS NOT NULL AND reviewed_by IS NOT NULL));
ALTER TABLE public_profiles DROP COLUMN publish_basis;
DROP TABLE marketplace_publication_consents;
ALTER TABLE tenants DROP COLUMN dispatch_mode, DROP COLUMN request_response_hours;
-- allocations: back to the 038 guard and the 005 exclusion constraint. Override allocations are released first (the 005 rule has no exemption).
UPDATE allocations SET active=false WHERE overlap_override AND active;
CREATE OR REPLACE FUNCTION allocations_commitment_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF NOT NEW.active THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('person'),hashtext(NEW.technician_id::text));
 IF EXISTS(SELECT 1 FROM public.provider_commitments c WHERE c.person_id=NEW.technician_id AND c.status='ACTIVE' AND c.span && tstzrange(NEW.start_at,NEW.busy_end_at,'[)')) THEN RAISE EXCEPTION 'resource busy' USING ERRCODE='23P01'; END IF;
 RETURN NEW;
END $$;
ALTER TABLE allocations DROP CONSTRAINT resource_no_overlap;
ALTER TABLE allocations ADD CONSTRAINT resource_no_overlap EXCLUDE USING gist
 (technician_id WITH =,tstzrange(start_at,busy_end_at,'[)') WITH &&) WHERE(active);
ALTER TABLE allocations DROP CONSTRAINT allocations_override_reason, DROP COLUMN override_by, DROP COLUMN override_reason, DROP COLUMN overlap_override, DROP COLUMN hold;
-- jobs: open requests are cancelled and their holds released; the 002 state set returns.
DROP TRIGGER jobs_request_guard ON jobs;
DROP FUNCTION public.jobs_request_guard();
UPDATE allocations a SET active=false FROM jobs j WHERE j.tenant_id=a.tenant_id AND j.id=a.job_id AND j.state='REQUESTED';
UPDATE jobs SET state='CANCELLED',version=version+1,updated_at=now() WHERE state='REQUESTED';
DROP INDEX jobs_open_requests;
ALTER TABLE jobs DROP CONSTRAINT jobs_request_consistent, DROP CONSTRAINT jobs_state_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_state_check CHECK(state IN ('SEARCHING','ADMIN_FALLBACK','CONFIRMED','EN_ROUTE','IN_PROGRESS','PAUSED','COMPLETION_SUBMITTED','ACCEPTED','CANCELLED'));
ALTER TABLE jobs DROP COLUMN request_status, DROP COLUMN requested_start_at, DROP COLUMN request_respond_by, DROP COLUMN request_decided_at,
 DROP COLUMN request_decided_by, DROP COLUMN request_note, DROP COLUMN intake_channel, DROP COLUMN intake_note;
DELETE FROM schema_migrations WHERE name='067_booking_requests.sql';
