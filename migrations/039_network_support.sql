-- M04 support for the network: network users can read their own identity row; origin businesses can list eligible receivers for their own transfer;
-- the acceptance of a transfer releases the source job through one narrow definer function (never a direct cross-tenant write).
CREATE POLICY users_net_own ON users FOR SELECT TO findfix_app USING(id=public.net_actor());
CREATE FUNCTION public.network_eligible_providers(p_transfer uuid) RETURNS TABLE(provider_id uuid, kind text, display_name text, verification text, verification_method text, completed integer, upheld_complaints integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE t record;
BEGIN
 SELECT * INTO t FROM public.job_transfers WHERE id=p_transfer AND origin_tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','dispatcher');
 IF NOT FOUND THEN RETURN; END IF;
 RETURN QUERY SELECT p.id,p.kind,p.display_name,p.verification,p.verification_method,
   (SELECT count(*)::int FROM public.provider_quality_events q WHERE q.provider_id=p.id AND q.kind='COMPLETED'),
   (SELECT count(*)::int FROM public.provider_quality_events q WHERE q.provider_id=p.id AND q.kind='COMPLAINT_UPHELD')
  FROM public.provider_profiles p
  WHERE public.network_active() AND public.provider_eligible(p.id) AND (p.owner_tenant_id IS NULL OR p.owner_tenant_id<>t.origin_tenant_id)
   AND EXISTS(SELECT 1 FROM public.provider_work_modes m WHERE m.provider_id=p.id AND m.flash_enabled)
   AND EXISTS(SELECT 1 FROM public.provider_capabilities pc WHERE pc.provider_id=p.id AND pc.category_id=t.category_id)
   AND EXISTS(SELECT 1 FROM public.provider_territories pt WHERE pt.provider_id=p.id AND pt.region_code=t.region_code)
  ORDER BY p.display_name;
END $$;
-- Called when the receiving provider has accepted an exchange award: the source job stays OWN (or whatever it was) but is marked transferred and releases its calendar slot.
CREATE FUNCTION public.network_mark_transferred(p_engagement uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE e record; t record;
BEGIN
 SELECT * INTO e FROM public.engagements WHERE id=p_engagement;
 IF NOT FOUND OR e.transfer_id IS NULL OR e.status<>'ACCEPTED' THEN RAISE EXCEPTION 'TRANSFER_NOT_ACCEPTED' USING ERRCODE='22023'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.engagement_awards a WHERE a.engagement_id=p_engagement AND a.status='ACCEPTED' AND a.provider_id=ANY(public.net_providers(false))) THEN RAISE EXCEPTION 'TRANSFER_NOT_ACCEPTED' USING ERRCODE='22023'; END IF;
 SELECT * INTO t FROM public.job_transfers WHERE id=e.transfer_id;
 UPDATE public.jobs SET transfer_status='TRANSFERRED',updated_at=now() WHERE tenant_id=t.origin_tenant_id AND id=t.origin_job_id AND transfer_status IS NULL;
 UPDATE public.allocations SET active=false WHERE tenant_id=t.origin_tenant_id AND job_id=t.origin_job_id AND active;
END $$;
DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['network_eligible_providers(uuid)','network_mark_transferred(uuid)'] LOOP
  EXECUTE format('ALTER FUNCTION public.%s OWNER TO findfix_authz',f); EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC',f); EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO findfix_app',f);
 END LOOP;
END $$;
GRANT UPDATE(transfer_status,updated_at) ON jobs TO findfix_authz;
GRANT UPDATE(active) ON allocations TO findfix_authz;
GRANT SELECT ON jobs TO findfix_authz;
CREATE POLICY authz_transfer_jobs ON jobs FOR SELECT TO findfix_authz USING(true);
CREATE POLICY authz_transfer_jobs_update ON jobs FOR UPDATE TO findfix_authz USING(true) WITH CHECK(true);
CREATE POLICY authz_transfer_alloc ON allocations FOR UPDATE TO findfix_authz USING(true) WITH CHECK(true);
