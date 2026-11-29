CREATE OR REPLACE FUNCTION public.platform_set_tenant_status(p_tenant uuid,p_status text,p_reason text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE old text;
BEGIN
 IF public.platform_role() IS DISTINCT FROM 'admin' THEN RAISE EXCEPTION 'PLATFORM_FORBIDDEN' USING ERRCODE='42501'; END IF;
 IF p_status NOT IN ('trial','active','past_due','restricted','closed') OR length(coalesce(p_reason,''))<3 THEN RAISE EXCEPTION 'INVALID_LIFECYCLE_CHANGE' USING ERRCODE='22023'; END IF;
 SELECT status INTO old FROM public.tenants WHERE id=p_tenant FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='22023'; END IF;
 IF old='closed' AND p_status<>'closed' THEN RAISE EXCEPTION 'TENANT_CLOSED_FINAL' USING ERRCODE='22023'; END IF;
 UPDATE public.tenants SET status=p_status WHERE id=p_tenant;
 PERFORM public.platform_record(public.platform_actor(),'tenant.status_changed',p_tenant,jsonb_build_object('from',old,'to',p_status,'reason',p_reason));
 RETURN old;
END $$;

CREATE OR REPLACE FUNCTION public.platform_set_channel(p_tenant uuid,p_channel text,p_active boolean,p_reason text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF public.platform_role() IS DISTINCT FROM 'admin' THEN RAISE EXCEPTION 'PLATFORM_FORBIDDEN' USING ERRCODE='42501'; END IF;
 IF p_channel NOT IN ('MARKETPLACE','FINDFIX_MANAGED','JOB_EXCHANGE') OR length(coalesce(p_reason,''))<3 THEN RAISE EXCEPTION 'INVALID_CHANNEL_CHANGE' USING ERRCODE='22023'; END IF;
 IF p_active AND NOT (p_channel = ANY(ARRAY(SELECT jsonb_array_elements_text(value) FROM public.platform_settings WHERE key='authorized_channels'))) THEN RAISE EXCEPTION 'CHANNEL_NOT_AUTHORIZED' USING ERRCODE='22023'; END IF;
 INSERT INTO public.tenant_channels(tenant_id,channel,active,reason,activated_by) VALUES(p_tenant,p_channel,p_active,p_reason,'platform')
  ON CONFLICT(tenant_id,channel) DO UPDATE SET active=EXCLUDED.active,reason=EXCLUDED.reason,activated_by='platform',updated_at=now();
 PERFORM public.platform_record(public.platform_actor(),'channel.changed',p_tenant,jsonb_build_object('channel',p_channel,'active',p_active,'reason',p_reason));
END $$;

CREATE OR REPLACE FUNCTION public.platform_set_tax_approval(p_tenant uuid,p_approved boolean,p_reference text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF public.platform_role() IS DISTINCT FROM 'admin' THEN RAISE EXCEPTION 'PLATFORM_FORBIDDEN' USING ERRCODE='42501'; END IF;
 IF length(coalesce(p_reference,''))<3 THEN RAISE EXCEPTION 'APPROVAL_REFERENCE_REQUIRED' USING ERRCODE='22023'; END IF;
 INSERT INTO public.finance_settings(tenant_id) VALUES(p_tenant) ON CONFLICT(tenant_id) DO NOTHING;
 UPDATE public.finance_settings SET tax_documents_approved=p_approved WHERE tenant_id=p_tenant;
 PERFORM public.platform_record(public.platform_actor(),'tax_documents.approval_changed',p_tenant,jsonb_build_object('approved',p_approved,'reference',p_reference));
END $$;

CREATE OR REPLACE FUNCTION public.network_sync_request(p_request uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE r record; done integer; live integer; st text;
BEGIN
 IF public.context_event() IS DISTINCT FROM 'network' THEN RAISE EXCEPTION 'NETWORK_PARTY_REQUIRED' USING ERRCODE='42501'; END IF;
 SELECT * INTO r FROM public.service_requests WHERE id=p_request FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF (r.consumer_user_id=public.net_actor() OR public.platform_actor() IS NOT NULL OR EXISTS(SELECT 1 FROM public.engagements e JOIN public.engagement_awards a ON a.engagement_id=e.id WHERE e.request_id=p_request AND a.provider_id=ANY(public.net_providers(false)))) IS NOT TRUE THEN
  RAISE EXCEPTION 'NETWORK_PARTY_REQUIRED' USING ERRCODE='42501';
 END IF;
 SELECT count(*) FILTER (WHERE status='COMPLETED'),count(*) FILTER (WHERE status NOT IN ('COMPLETED','CANCELLED')) INTO done,live FROM public.engagements WHERE request_id=p_request;
 IF done>0 THEN st:='COMPLETED'; ELSIF live>0 THEN st:='AWARDED';
 ELSIF r.status='AWARDED' THEN st:=CASE WHEN r.expires_at>now() THEN 'OPEN' ELSE 'EXPIRED' END; ELSE st:=r.status; END IF;
 IF st<>r.status THEN UPDATE public.service_requests SET status=st,version=version+1 WHERE id=p_request; END IF;
 IF st='OPEN' AND r.channel='MARKETPLACE' THEN
  UPDATE public.provider_quotations SET status='WITHDRAWN' WHERE request_id=p_request AND status='SELECTED';
  UPDATE public.provider_quotations SET status='SUBMITTED' WHERE request_id=p_request AND status='NOT_SELECTED' AND valid_until>now();
 END IF;
 RETURN st;
END $$;

CREATE OR REPLACE FUNCTION public.network_transfer_award_released(p_engagement uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE e record; t record; st text;
BEGIN
 IF public.context_event() IS DISTINCT FROM 'network' THEN RAISE EXCEPTION 'NETWORK_PARTY_REQUIRED' USING ERRCODE='42501'; END IF;
 SELECT * INTO e FROM public.engagements WHERE id=p_engagement;
 IF NOT FOUND OR e.transfer_id IS NULL THEN RETURN NULL; END IF;
 IF (EXISTS(SELECT 1 FROM public.engagement_awards a WHERE a.engagement_id=p_engagement AND a.provider_id=ANY(public.net_providers(false)) AND a.status IN ('DECLINED','EXPIRED','RELEASED'))
         OR (e.origin_tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','dispatcher'))) IS NOT TRUE THEN RAISE EXCEPTION 'NETWORK_PARTY_REQUIRED' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT 1 FROM public.engagement_awards a WHERE a.engagement_id=p_engagement AND a.status IN ('AWARDED','ACCEPTED')) THEN RAISE EXCEPTION 'AWARD_STATE_INVALID' USING ERRCODE='23514'; END IF;
 SELECT * INTO t FROM public.job_transfers WHERE id=e.transfer_id FOR UPDATE;
 IF t.status NOT IN ('AWARDED','ACCEPTED') THEN RETURN t.status; END IF;
 st:=CASE WHEN t.expires_at>now() THEN 'OPEN' ELSE 'EXPIRED' END;
 UPDATE public.job_transfers SET status=st,engagement_id=NULL,version=version+1 WHERE id=t.id;
 UPDATE public.transfer_offers SET status='WITHDRAWN' WHERE transfer_id=t.id AND status='SELECTED';
 UPDATE public.transfer_offers SET status=CASE WHEN st='OPEN' THEN 'OFFERED' ELSE 'EXPIRED' END WHERE transfer_id=t.id AND status='NOT_SELECTED';
 RETURN st;
END $$;

CREATE OR REPLACE FUNCTION public.cdp_eligible(p_profile uuid, p_purpose text, p_channel text) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE pu record; c record; reason text;
BEGIN
 IF (p_profile=public.cdp_profile_id() OR public.platform_actor() IS NOT NULL OR public.request_context()->>'kind'='system') IS NOT TRUE THEN RAISE EXCEPTION 'CDP_FORBIDDEN' USING ERRCODE='42501'; END IF;
 SELECT * INTO pu FROM public.cdp_purposes WHERE code=p_purpose AND active;
 IF NOT FOUND THEN RETURN jsonb_build_object('eligible',false,'reason','PURPOSE_UNKNOWN'); END IF;
 IF EXISTS(SELECT 1 FROM public.cdp_profiles WHERE id=p_profile AND erased_at IS NOT NULL) THEN RETURN jsonb_build_object('eligible',false,'reason','PROFILE_ERASED'); END IF;
 IF EXISTS(SELECT 1 FROM public.cdp_suppressions s WHERE s.profile_id=p_profile AND s.lifted_at IS NULL AND (s.scope='GLOBAL' OR (s.scope='PURPOSE' AND s.purpose_code=p_purpose) OR (s.scope='CHANNEL' AND s.channel=p_channel))) THEN RETURN jsonb_build_object('eligible',false,'reason','SUPPRESSED'); END IF;
 IF pu.requires_consent THEN
  SELECT * INTO c FROM public.cdp_consents WHERE profile_id=p_profile AND purpose_code=p_purpose AND channel=p_channel ORDER BY recorded_at DESC,id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('eligible',false,'reason','NO_CONSENT'); END IF;
  IF c.status<>'GRANTED' THEN RETURN jsonb_build_object('eligible',false,'reason','CONSENT_WITHDRAWN'); END IF;
  RETURN jsonb_build_object('eligible',true,'reason','CONSENT_GRANTED','notice_version',c.notice_version,'legal_basis',c.legal_basis);
 END IF;
 RETURN jsonb_build_object('eligible',true,'reason','NO_CONSENT_REQUIRED_FOR_PURPOSE');
END $$;

CREATE OR REPLACE FUNCTION public.claim_ids() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE(array_agg(c.id),ARRAY[]::uuid[]) FROM public.claims c WHERE
  (c.tenant_id IS NOT NULL AND c.tenant_id=public.authenticated_tenant() AND (public.context_role() IN ('owner','admin','dispatcher','accountant')
     OR (public.context_role()='customer' AND c.customer_id IN (SELECT id FROM public.customers x WHERE x.tenant_id=c.tenant_id AND x.user_id=(public.request_context()->>'user')::uuid))
     OR (public.context_role()='representative' AND c.customer_id=ANY(public.rep_customer_ids()) AND c.job_id IN (SELECT j.id FROM public.jobs j WHERE j.tenant_id=c.tenant_id AND j.site_id=ANY(public.rep_site_ids())))))
  OR (c.engagement_id IS NOT NULL AND c.engagement_id=ANY(public.net_visible_engagements()))
  OR (c.engagement_id IS NOT NULL AND public.platform_role() IN ('admin','support'))
$$;

DROP POLICY read_party ON claims;
CREATE POLICY read_party ON claims FOR SELECT TO findfix_app USING (
 id=ANY(public.claim_ids()) OR
 (filed_by=(public.request_context()->>'user')::uuid AND
  (tenant_id=public.authenticated_tenant() OR consumer_user_id=public.net_actor()))
);
CREATE POLICY erase_codes ON cdp_link_codes FOR DELETE TO findfix_app USING(public.platform_role()='admin');
CREATE POLICY erase_read_codes ON cdp_link_codes FOR SELECT TO findfix_app USING(public.platform_role()='admin');

-- All link creation and erasure take the same profile lock. Preserve unlink/history operations.
CREATE FUNCTION public.require_active_link_profile() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.profile_id::text, 453));
 IF NOT EXISTS(SELECT 1 FROM public.cdp_profiles WHERE id=NEW.profile_id AND erased_at IS NULL) THEN
  RAISE EXCEPTION 'PROFILE_ERASED' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION public.require_active_link_profile() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.require_active_link_profile() FROM PUBLIC;
CREATE TRIGGER active_profile BEFORE INSERT ON cdp_links FOR EACH ROW EXECUTE FUNCTION public.require_active_link_profile();
CREATE TRIGGER active_profile BEFORE INSERT ON cdp_link_codes FOR EACH ROW EXECUTE FUNCTION public.require_active_link_profile();
CREATE TRIGGER active_profile BEFORE INSERT ON cdp_match_candidates FOR EACH ROW EXECUTE FUNCTION public.require_active_link_profile();
CREATE TRIGGER active_profile BEFORE INSERT ON cdp_identifiers FOR EACH ROW EXECUTE FUNCTION public.require_active_link_profile();
UPDATE cdp_identifiers SET verified=false,verification_method=NULL,verified_at=NULL WHERE verification_method='ACCOUNT_LOGIN';
UPDATE cdp_links SET unlinked_at=now(),unlinked_reason='Profile erased' WHERE unlinked_at IS NULL AND profile_id IN (SELECT id FROM cdp_profiles WHERE erased_at IS NOT NULL);
DELETE FROM cdp_link_codes WHERE profile_id IN (SELECT id FROM cdp_profiles WHERE erased_at IS NOT NULL);
UPDATE cdp_match_candidates SET status='REJECTED',decided_at=now(),decision_note='Profile erased' WHERE status='PENDING_REVIEW' AND profile_id IN (SELECT id FROM cdp_profiles WHERE erased_at IS NOT NULL);

-- Invalidate legacy bearer values that have already been distributed in stored messages/backups.
UPDATE tracking_links SET revoked_at=now(),revoked_by=created_by
 WHERE revoked_at IS NULL AND token_hash IN (
 SELECT encode(digest(matches[1],'sha256'),'hex') FROM (
  SELECT subject || ' ' || body AS message FROM notifications UNION ALL SELECT subject || ' ' || body FROM notification_sandbox
 ) m CROSS JOIN LATERAL regexp_matches(message,'/track[.]html#t=([A-Za-z0-9_-]{43})','g') AS matches
 );
ALTER TABLE notifications DISABLE TRIGGER notifications_guard;
UPDATE notifications SET subject=regexp_replace(subject,'/track[.]html#t=[A-Za-z0-9_-]{43}','/','g'), body=regexp_replace(body,'/track[.]html#t=[A-Za-z0-9_-]{43}','/','g')
 WHERE subject LIKE '%/track.html#t=%' OR body LIKE '%/track.html#t=%';
ALTER TABLE notifications ENABLE TRIGGER notifications_guard;
UPDATE notification_sandbox SET subject=regexp_replace(subject,'/track[.]html#t=[A-Za-z0-9_-]{43}','/','g'), body=regexp_replace(body,'/track[.]html#t=[A-Za-z0-9_-]{43}','/','g')
 WHERE subject LIKE '%/track.html#t=%' OR body LIKE '%/track.html#t=%';

CREATE TABLE waitlist_switch_history (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 changed_by name NOT NULL, old_value jsonb NOT NULL, new_value jsonb NOT NULL
);
ALTER TABLE waitlist_switch_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE waitlist_switch_history FORCE ROW LEVEL SECURITY;
CREATE POLICY scope_read ON waitlist_switch_history FOR SELECT TO findfix_app USING(public.has_platform_scope('WAITLIST_ADMIN'));
CREATE FUNCTION record_waitlist_switch() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(548001);
 IF NEW.value='false'::jsonb THEN DELETE FROM public.waitlist_challenges; END IF;
 INSERT INTO public.waitlist_switch_history(changed_by,old_value,new_value) VALUES(session_user,OLD.value,NEW.value);
 RETURN NEW;
END $$;
CREATE TRIGGER waitlist_switch_record BEFORE UPDATE OF value ON platform_settings FOR EACH ROW
 WHEN (OLD.key='waitlist_collection_active' AND OLD.value IS DISTINCT FROM NEW.value) EXECUTE FUNCTION record_waitlist_switch();

CREATE TABLE waitlist_challenges (
 id uuid PRIMARY KEY, contact_hash text NOT NULL, code_hash text NOT NULL,
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
 expires_at timestamptz NOT NULL DEFAULT now()+interval '10 minutes'
);
CREATE INDEX waitlist_challenges_expiry ON waitlist_challenges(expires_at);
ALTER TABLE waitlist_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE waitlist_challenges FORCE ROW LEVEL SECURITY;
CREATE POLICY challenge_service ON waitlist_challenges FOR ALL TO findfix_app
 USING(public.request_context()->>'kind'='system' AND public.request_context()->>'scope'='waitlist')
 WITH CHECK(public.request_context()->>'kind'='system' AND public.request_context()->>'scope'='waitlist');
CREATE POLICY challenge_purge ON waitlist_challenges FOR DELETE TO findfix_app USING(public.has_platform_scope('WAITLIST_ADMIN') AND expires_at<=now());
CREATE POLICY challenge_expiry_read ON waitlist_challenges FOR SELECT TO findfix_app USING(public.has_platform_scope('WAITLIST_ADMIN') AND expires_at<=now());

CREATE OR REPLACE FUNCTION public.policy_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor uuid:=public.platform_actor();
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'POLICY_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF NEW.kind='MARKETPLACE_FEE' THEN
  IF jsonb_typeof(NEW.body->'applies_to')<>'array' OR jsonb_array_length(NEW.body->'applies_to')=0
     OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(NEW.body->'applies_to') a WHERE a NOT IN ('MARKETPLACE','FINDFIX_MANAGED','JOB_EXCHANGE')) THEN
   RAISE EXCEPTION 'FEE_POLICY_INVALID_SCOPE' USING ERRCODE='23514'; -- OWN jobs and internal assignment can never carry a platform fee
  END IF;
 END IF;
 IF TG_OP='INSERT' THEN
  -- Version 0 is the system-created BASELINE of a legacy plan (its terms as they stood before the first governed version); only the signed policy_baseline event may create it.
  IF NEW.version=0 AND NEW.kind='PLAN' AND NEW.status='ACTIVE' AND public.context_event()='policy_baseline' AND actor IS NOT NULL AND public.has_platform_scope('MONETIZATION_ACTIVATE') THEN RETURN NEW; END IF;
  IF NEW.status<>'DRAFT' OR NEW.version=0 OR NEW.approved_by IS NOT NULL OR NEW.approved_at IS NOT NULL OR NEW.activated_by IS NOT NULL OR NEW.activated_at IS NOT NULL OR NEW.effective_from IS NOT NULL OR NEW.effective_to IS NOT NULL OR NEW.created_by IS DISTINCT FROM actor OR actor IS NULL OR NOT public.has_platform_scope('MONETIZATION_EDIT') THEN RAISE EXCEPTION 'POLICY_SCOPE_REQUIRED' USING ERRCODE='42501'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.kind<>OLD.kind OR NEW.policy_key<>OLD.policy_key OR NEW.version<>OLD.version OR NEW.created_by<>OLD.created_by OR NEW.created_at<>OLD.created_at THEN RAISE EXCEPTION 'POLICY_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF actor IS NULL THEN RAISE EXCEPTION 'POLICY_SCOPE_REQUIRED' USING ERRCODE='42501'; END IF;
 IF NEW.id IS DISTINCT FROM OLD.id OR NEW.rollback_of IS DISTINCT FROM OLD.rollback_of THEN RAISE EXCEPTION 'POLICY_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF (OLD.status<>'DRAFT' OR NEW.status NOT IN ('APPROVED','REJECTED')) AND (NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.approved_at IS DISTINCT FROM OLD.approved_at) THEN RAISE EXCEPTION 'POLICY_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF (OLD.status<>'APPROVED' OR NEW.status<>'ACTIVE') AND (NEW.activated_by IS DISTINCT FROM OLD.activated_by OR NEW.activated_at IS DISTINCT FROM OLD.activated_at) THEN RAISE EXCEPTION 'POLICY_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF OLD.status='DRAFT' AND NEW.status='DRAFT' THEN
  IF NOT public.has_platform_scope('MONETIZATION_EDIT') THEN RAISE EXCEPTION 'POLICY_SCOPE_REQUIRED' USING ERRCODE='42501'; END IF;
  IF NEW.body IS DISTINCT FROM OLD.body OR NEW.note IS DISTINCT FROM OLD.note THEN
   INSERT INTO public.policy_events(policy_id,action,actor_id) VALUES(OLD.id,'edited',actor);
  END IF;
  RETURN NEW;
 END IF;
 IF NEW.body IS DISTINCT FROM OLD.body OR NEW.note IS DISTINCT FROM OLD.note THEN RAISE EXCEPTION 'POLICY_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF OLD.status='DRAFT' AND NEW.status IN ('APPROVED','REJECTED') THEN
  IF NOT public.has_platform_scope('MONETIZATION_APPROVE') OR NEW.approved_by IS DISTINCT FROM actor OR actor=OLD.created_by OR EXISTS(SELECT 1 FROM public.policy_events WHERE policy_id=OLD.id AND action='edited' AND actor_id=actor) THEN RAISE EXCEPTION 'POLICY_APPROVAL_NOT_ALLOWED' USING ERRCODE='42501'; END IF;
  NEW.approved_at:=now(); RETURN NEW;
 END IF;
 IF OLD.status='APPROVED' AND NEW.status='ACTIVE' THEN
  IF NOT public.has_platform_scope('MONETIZATION_ACTIVATE') OR NEW.activated_by IS DISTINCT FROM actor THEN RAISE EXCEPTION 'POLICY_ACTIVATION_NOT_ALLOWED' USING ERRCODE='42501'; END IF;
  IF NEW.effective_from IS NULL OR NEW.effective_from < now()-interval '1 minute' THEN RAISE EXCEPTION 'POLICY_NOT_RETROACTIVE' USING ERRCODE='23514'; END IF; -- no retroactive effect
  NEW.activated_at:=now(); RETURN NEW;
 END IF;
 IF OLD.status='ACTIVE' AND NEW.status IN ('ACTIVE','ROLLED_BACK') THEN
  IF NOT public.has_platform_scope('MONETIZATION_ACTIVATE') THEN RAISE EXCEPTION 'POLICY_ACTIVATION_NOT_ALLOWED' USING ERRCODE='42501'; END IF;
  IF NEW.effective_from IS DISTINCT FROM OLD.effective_from OR NEW.activated_by IS DISTINCT FROM OLD.activated_by THEN RAISE EXCEPTION 'POLICY_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'POLICY_TRANSITION_INVALID' USING ERRCODE='23514';
END $$;

CREATE POLICY notify_tracking_read ON tracking_links FOR SELECT TO findfix_app USING(
 tenant_id=(public.request_context()->>'tenant')::uuid AND public.request_context()->>'kind'='system' AND public.request_context()->>'scope'='notify'
 AND EXISTS(SELECT 1 FROM public.notifications n WHERE n.tenant_id=tracking_links.tenant_id AND n.entity_id=tracking_links.job_id
  AND n.recipient_kind='customer' AND n.status='queued' AND n.channel<>'IN_APP')
);
