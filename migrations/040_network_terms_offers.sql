-- M04: the awarded provider may read the time window and hop of its own transfer engagement (nothing else about the origin); offers are validated in the database.
CREATE FUNCTION public.network_transfer_terms(p_engagement uuid) RETURNS TABLE(window_start timestamptz, window_end timestamptz, hop integer, kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT t.window_start,t.window_end,t.hop,t.kind FROM public.engagements e JOIN public.job_transfers t ON t.id=e.transfer_id
 WHERE e.id=p_engagement AND EXISTS(SELECT 1 FROM public.engagement_awards a WHERE a.engagement_id=e.id AND a.status='ACCEPTED' AND a.provider_id=ANY(public.net_providers(false)))
$$;
ALTER FUNCTION public.network_transfer_terms(uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.network_transfer_terms(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.network_transfer_terms(uuid) TO findfix_app;
-- Offers need an eligible provider with flash work enabled, a matching capability and territory, and a transfer that is open and not the provider's own.
CREATE FUNCTION offers_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE t record; p record;
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.transfer_id<>OLD.transfer_id OR NEW.provider_id<>OLD.provider_id OR NEW.price_satang IS DISTINCT FROM OLD.price_satang THEN RAISE EXCEPTION 'OFFER_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF OLD.status IN ('SELECTED','NOT_SELECTED','WITHDRAWN','EXPIRED') AND NEW.status<>OLD.status AND NOT (public.context_event()='network' AND ((OLD.status='SELECTED' AND NEW.status='WITHDRAWN') OR (OLD.status='NOT_SELECTED' AND NEW.status IN ('OFFERED','EXPIRED')))) THEN RAISE EXCEPTION 'OFFER_STATE_FINAL' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 SELECT * INTO t FROM public.job_transfers WHERE id=NEW.transfer_id;
 SELECT * INTO p FROM public.provider_profiles WHERE id=NEW.provider_id;
 IF NOT FOUND OR t.id IS NULL OR t.status<>'OPEN' OR t.expires_at<=now() OR NOT public.network_active() THEN RAISE EXCEPTION 'TRANSFER_NOT_OPEN' USING ERRCODE='23514'; END IF;
 IF p.owner_tenant_id IS NOT NULL AND p.owner_tenant_id=t.origin_tenant_id THEN RAISE EXCEPTION 'OWN_TRANSFER_FORBIDDEN' USING ERRCODE='23514'; END IF;
 IF NOT public.provider_eligible(p.id) OR NOT EXISTS(SELECT 1 FROM public.provider_work_modes m WHERE m.provider_id=p.id AND m.flash_enabled)
    OR NOT EXISTS(SELECT 1 FROM public.provider_capabilities c WHERE c.provider_id=p.id AND c.category_id=t.category_id)
    OR NOT EXISTS(SELECT 1 FROM public.provider_territories x WHERE x.provider_id=p.id AND x.region_code=t.region_code) THEN RAISE EXCEPTION 'PROVIDER_NOT_ELIGIBLE' USING ERRCODE='23514'; END IF;
 IF NEW.status<>'OFFERED' THEN RAISE EXCEPTION 'OFFER_STATE_FINAL' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION offers_guard() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION offers_guard() FROM PUBLIC;
CREATE TRIGGER offers_guard BEFORE INSERT OR UPDATE ON transfer_offers FOR EACH ROW EXECUTE FUNCTION offers_guard();
CREATE POLICY quality_insert ON provider_quality_events FOR INSERT TO findfix_app WITH CHECK(public.context_event()='network');
GRANT SELECT ON job_transfers,provider_profiles,provider_work_modes,provider_capabilities,provider_territories TO findfix_authz;

-- Status changes of rows a party may not read (the consumer's request, the origin's transfer) go through narrow definer functions, not through direct updates.
GRANT UPDATE(status,version) ON service_requests TO findfix_authz;
GRANT UPDATE(status) ON provider_quotations TO findfix_authz;
GRANT UPDATE(status,engagement_id,version) ON job_transfers TO findfix_authz;
GRANT UPDATE(status) ON transfer_offers TO findfix_authz;
GRANT SELECT ON provider_quotations,transfer_offers TO findfix_authz;
CREATE POLICY authz_update_requests ON service_requests FOR UPDATE TO findfix_authz USING(true) WITH CHECK(true);
CREATE POLICY authz_rw_quotations ON provider_quotations FOR SELECT TO findfix_authz USING(true);
CREATE POLICY authz_update_quotations ON provider_quotations FOR UPDATE TO findfix_authz USING(true) WITH CHECK(true);
CREATE POLICY authz_update_transfers ON job_transfers FOR UPDATE TO findfix_authz USING(true) WITH CHECK(true);
CREATE POLICY authz_rw_offers ON transfer_offers FOR SELECT TO findfix_authz USING(true);
CREATE POLICY authz_update_offers ON transfer_offers FOR UPDATE TO findfix_authz USING(true) WITH CHECK(true);
CREATE FUNCTION public.network_sync_request(p_request uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE r record; done integer; live integer; st text;
BEGIN
 SELECT * INTO r FROM public.service_requests WHERE id=p_request FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF NOT (r.consumer_user_id=public.net_actor() OR public.platform_actor() IS NOT NULL OR EXISTS(SELECT 1 FROM public.engagements e JOIN public.engagement_awards a ON a.engagement_id=e.id WHERE e.request_id=p_request AND a.provider_id=ANY(public.net_providers(false)))) THEN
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
-- A declined or expired transfer award returns the transfer to OPEN (until it expires) and frees the other offers; the receiver accepting marks it ACCEPTED.
CREATE FUNCTION public.network_transfer_award_released(p_engagement uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE e record; t record; st text;
BEGIN
 SELECT * INTO e FROM public.engagements WHERE id=p_engagement;
 IF NOT FOUND OR e.transfer_id IS NULL THEN RETURN NULL; END IF;
 IF NOT (EXISTS(SELECT 1 FROM public.engagement_awards a WHERE a.engagement_id=p_engagement AND a.provider_id=ANY(public.net_providers(false)) AND a.status IN ('DECLINED','EXPIRED','RELEASED'))
         OR (e.origin_tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','dispatcher'))) THEN RAISE EXCEPTION 'NETWORK_PARTY_REQUIRED' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT 1 FROM public.engagement_awards a WHERE a.engagement_id=p_engagement AND a.status IN ('AWARDED','ACCEPTED')) THEN RAISE EXCEPTION 'AWARD_STATE_INVALID' USING ERRCODE='23514'; END IF;
 SELECT * INTO t FROM public.job_transfers WHERE id=e.transfer_id FOR UPDATE;
 IF t.status NOT IN ('AWARDED','ACCEPTED') THEN RETURN t.status; END IF;
 st:=CASE WHEN t.expires_at>now() THEN 'OPEN' ELSE 'EXPIRED' END;
 UPDATE public.job_transfers SET status=st,engagement_id=NULL,version=version+1 WHERE id=t.id;
 UPDATE public.transfer_offers SET status='WITHDRAWN' WHERE transfer_id=t.id AND status='SELECTED';
 UPDATE public.transfer_offers SET status=CASE WHEN st='OPEN' THEN 'OFFERED' ELSE 'EXPIRED' END WHERE transfer_id=t.id AND status='NOT_SELECTED';
 RETURN st;
END $$;
-- Replaces the 039 version: the accepted transfer is marked ACCEPTED here as well.
CREATE OR REPLACE FUNCTION public.network_mark_transferred(p_engagement uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE e record; t record;
BEGIN
 SELECT * INTO e FROM public.engagements WHERE id=p_engagement;
 IF NOT FOUND OR e.transfer_id IS NULL OR e.status<>'ACCEPTED' THEN RAISE EXCEPTION 'TRANSFER_NOT_ACCEPTED' USING ERRCODE='22023'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.engagement_awards a WHERE a.engagement_id=p_engagement AND a.status='ACCEPTED' AND a.provider_id=ANY(public.net_providers(false))) THEN RAISE EXCEPTION 'TRANSFER_NOT_ACCEPTED' USING ERRCODE='22023'; END IF;
 SELECT * INTO t FROM public.job_transfers WHERE id=e.transfer_id;
 UPDATE public.job_transfers SET status='ACCEPTED',version=version+1 WHERE id=t.id AND status='AWARDED';
 UPDATE public.jobs SET transfer_status='TRANSFERRED',updated_at=now() WHERE tenant_id=t.origin_tenant_id AND id=t.origin_job_id AND transfer_status IS NULL;
 UPDATE public.allocations SET active=false WHERE tenant_id=t.origin_tenant_id AND job_id=t.origin_job_id AND active;
END $$;
DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['network_sync_request(uuid)','network_transfer_award_released(uuid)'] LOOP
  EXECUTE format('ALTER FUNCTION public.%s OWNER TO findfix_authz',f); EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC',f); EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO findfix_app',f);
 END LOOP;
END $$;
