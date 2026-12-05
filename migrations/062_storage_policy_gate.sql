-- FINDFIX-FINAL-COMMERCIAL-LAUNCH-001-A-FINAL: one central storage enforcement point and the Free Beta storage gate. No storage value is invented here.
--  * Stored tenant bytes = work evidence photos + tenant assets (logos) + public portfolio images of the tenant's provider profile.
--    public.tenant_storage_bytes() is the single measure (usage display, plan checks, quota).
--  * Triggers on INSERT and on UPDATE of the stored bytes, on every table that stores tenant uploads, enforce max_storage_mb (growth only: the delta).
--    The value comes from the tenant's pinned plan terms; a pinned version that does not state it falls back to the plan's terms in force (a missing key is
--    not "unlimited"), then to the plan head for an ungoverned plan. Without any approved numeric value nothing is enforced, which is why:
--  * public.start_free_plan() starts a Free subscription only when the governed Free terms state a numeric max_storage_mb, or when the owner-only setting
--    free_onboarding_restricted_uat is true (restricted UAT behind access control, used to collect real storage evidence before a value is approved).
--  * free_onboarding_plan_code and free_onboarding_restricted_uat are owner-only settings (a platform admin session cannot change them).
DROP POLICY settings_write ON platform_settings;
CREATE POLICY settings_write ON platform_settings FOR UPDATE TO findfix_app
 USING(public.platform_role()='admin' AND key NOT IN ('authorized_channels','network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed','cdp_projection_active','rewards_approved','waitlist_collection_active','founding_applications_open','public_directory_active','policy_governance_active','real_billing_enabled','free_onboarding_plan_code','free_onboarding_restricted_uat'))
 WITH CHECK(public.platform_role()='admin' AND key NOT IN ('authorized_channels','network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed','cdp_projection_active','rewards_approved','waitlist_collection_active','founding_applications_open','public_directory_active','policy_governance_active','real_billing_enabled','free_onboarding_plan_code','free_onboarding_restricted_uat'));

CREATE FUNCTION public.tenant_storage_bytes(p_tenant uuid) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE((SELECT sum(octet_length(e.photo)) FROM public.work_evidence e WHERE e.tenant_id=p_tenant),0)
       +COALESCE((SELECT sum(a.size_bytes) FROM public.tenant_assets a WHERE a.tenant_id=p_tenant),0)
       +COALESCE((SELECT sum(i.size_bytes) FROM public.public_portfolio_images i JOIN public.provider_profiles pp ON pp.id=i.provider_id WHERE pp.owner_tenant_id=p_tenant),0)
$$;
ALTER FUNCTION public.tenant_storage_bytes(uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.tenant_storage_bytes(uuid) FROM PUBLIC;
-- work_evidence(tenant_id,photo), subscriptions, plans (028), provider_profiles (050) and public_portfolio_images (052) are already readable by the helper.
GRANT SELECT(tenant_id,size_bytes) ON tenant_assets TO findfix_authz;
CREATE POLICY storage_authz_read ON tenant_assets FOR SELECT TO findfix_authz USING(true);

CREATE FUNCTION public.storage_quota_check(p_tenant uuid, p_add bigint) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE lim jsonb;
BEGIN
 IF p_tenant IS NULL OR coalesce(p_add,0)<=0 THEN RETURN; END IF;
 SELECT COALESCE(pv.body->'limits'->'max_storage_mb', nv.body->'limits'->'max_storage_mb', p.limits->'max_storage_mb') INTO lim
   FROM public.subscriptions s JOIN public.plans p ON p.id=s.plan_id
   LEFT JOIN public.policy_versions pv ON pv.id=s.plan_policy_version_id
   LEFT JOIN public.policy_versions nv ON nv.id=public.plan_version_in_force(p.code)
  WHERE s.tenant_id=p_tenant;
 IF lim IS NULL OR jsonb_typeof(lim)<>'number' THEN RETURN; END IF; -- no approved numeric storage value anywhere: not enforced (see start_free_plan)
 PERFORM pg_advisory_xact_lock(hashtextextended('quota:'||p_tenant::text||':max_storage_mb',0));
 IF public.tenant_storage_bytes(p_tenant)+p_add > (lim#>>'{}')::numeric*1048576 THEN RAISE EXCEPTION 'STORAGE_LIMIT_REACHED' USING ERRCODE='23514'; END IF;
END $$;
ALTER FUNCTION public.storage_quota_check(uuid,bigint) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.storage_quota_check(uuid,bigint) FROM PUBLIC;

-- Growth = new size minus old size (an UPDATE that enlarges stored bytes is checked like an INSERT).
CREATE FUNCTION public.work_evidence_storage_quota() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 PERFORM public.storage_quota_check(NEW.tenant_id, coalesce(octet_length(NEW.photo),0) - CASE WHEN TG_OP='UPDATE' THEN coalesce(octet_length(OLD.photo),0) ELSE 0 END);
 RETURN NEW;
END $$;
CREATE FUNCTION public.tenant_assets_storage_quota() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 PERFORM public.storage_quota_check(NEW.tenant_id, NEW.size_bytes - CASE WHEN TG_OP='UPDATE' THEN OLD.size_bytes ELSE 0 END);
 RETURN NEW;
END $$;
CREATE FUNCTION public.portfolio_images_storage_quota() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 -- An independent technician's profile has no tenant (no subscription): nothing to enforce here.
 PERFORM public.storage_quota_check((SELECT pp.owner_tenant_id FROM public.provider_profiles pp WHERE pp.id=NEW.provider_id), NEW.size_bytes - CASE WHEN TG_OP='UPDATE' THEN OLD.size_bytes ELSE 0 END);
 RETURN NEW;
END $$;
ALTER FUNCTION public.work_evidence_storage_quota() OWNER TO findfix_authz;
ALTER FUNCTION public.tenant_assets_storage_quota() OWNER TO findfix_authz;
ALTER FUNCTION public.portfolio_images_storage_quota() OWNER TO findfix_authz;
-- The signed-in tenant's own stored bytes (usage display); no tenant id parameter, so nothing to enumerate.
CREATE FUNCTION public.my_storage_bytes() RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $f$ SELECT public.tenant_storage_bytes(public.authenticated_tenant()) $f$;
ALTER FUNCTION public.my_storage_bytes() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.my_storage_bytes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.my_storage_bytes() TO findfix_app;
CREATE TRIGGER work_evidence_storage_quota BEFORE INSERT OR UPDATE OF photo ON work_evidence FOR EACH ROW EXECUTE FUNCTION public.work_evidence_storage_quota();
CREATE TRIGGER tenant_assets_storage_quota BEFORE INSERT OR UPDATE OF size_bytes, data ON tenant_assets FOR EACH ROW EXECUTE FUNCTION public.tenant_assets_storage_quota();
CREATE TRIGGER portfolio_images_storage_quota BEFORE INSERT OR UPDATE OF size_bytes, bytes ON public_portfolio_images FOR EACH ROW EXECUTE FUNCTION public.portfolio_images_storage_quota();

-- Platform usage (plan-change checks) uses the same measure.
CREATE OR REPLACE FUNCTION public.platform_tenant_usage(p_tenant uuid) RETURNS TABLE(technicians integer,branches integer,jobs_this_month integer,storage_mb integer) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF public.platform_actor() IS NULL THEN RAISE EXCEPTION 'PLATFORM_FORBIDDEN' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT (SELECT count(*)::int FROM public.technicians x WHERE x.tenant_id=p_tenant),
  (SELECT count(*)::int FROM public.branches b WHERE b.tenant_id=p_tenant),
  (SELECT count(*)::int FROM public.jobs j JOIN public.tenants t ON t.id=j.tenant_id WHERE j.tenant_id=p_tenant AND (j.created_at AT TIME ZONE t.timezone)>=date_trunc('month',now() AT TIME ZONE t.timezone)),
  ceil(public.tenant_storage_bytes(p_tenant)/1048576.0)::int;
END $$;

CREATE OR REPLACE FUNCTION public.start_free_plan(p_tenant uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE v_code text; plan record; pin uuid; governed jsonb;
BEGIN
 -- Only the registration that created this tenant, in the same transaction, as its owner.
 IF public.request_context()->>'tenant' IS DISTINCT FROM p_tenant::text OR public.request_context()->>'role' IS DISTINCT FROM 'owner'
    OR public.request_context()->>'kind' IS DISTINCT FROM 'auth' OR public.request_context()->>'scope' IS DISTINCT FROM 'member-write'
    OR NOT EXISTS(SELECT 1 FROM public.tenants t WHERE t.id=p_tenant AND t.created_at=now()) THEN RAISE EXCEPTION 'FREE_PLAN_NOT_ALLOWED' USING ERRCODE='42501'; END IF;
 SELECT value#>>'{}' INTO v_code FROM public.platform_settings WHERE key='free_onboarding_plan_code';
 IF v_code IS NULL OR v_code='' THEN RETURN NULL; END IF;
 SELECT * INTO plan FROM public.plans p WHERE p.code=v_code;
 IF NOT FOUND THEN RAISE EXCEPTION 'FREE_PLAN_INVALID' USING ERRCODE='23514'; END IF;
 -- Public Free Beta needs an approved, enforceable storage policy; restricted UAT may run without one to collect usage evidence.
 SELECT body INTO governed FROM public.policy_versions WHERE id=public.plan_version_in_force(plan.code);
 IF jsonb_typeof(governed->'limits'->'max_storage_mb') IS DISTINCT FROM 'number'
    AND (SELECT value FROM public.platform_settings WHERE key='free_onboarding_restricted_uat') IS DISTINCT FROM 'true'::jsonb THEN
  RAISE EXCEPTION 'STORAGE_POLICY_REQUIRED' USING ERRCODE='23514';
 END IF;
 INSERT INTO public.subscriptions(tenant_id,plan_id,status,period_start,period_end,activation_basis,activation_reason,activated_at)
  VALUES(p_tenant,plan.id,'ACTIVE',now(),'infinity','FREE_PLAN','Free plan at business registration (no charge, no expiry)',now());
 SELECT plan_policy_version_id INTO pin FROM public.subscriptions WHERE tenant_id=p_tenant;
 INSERT INTO public.subscription_terms_history(tenant_id,plan_code,policy_version_id,reason,snapshot) VALUES(p_tenant,plan.code,pin,'PINNED',public.version_snapshot(pin));
 INSERT INTO public.subscription_events(tenant_id,actor_kind,actor_id,action,detail) VALUES(p_tenant,'system',NULL,'free_plan_started',jsonb_build_object('plan',plan.code,'basis','FREE_PLAN'));
 RETURN plan.code;
END $$;
