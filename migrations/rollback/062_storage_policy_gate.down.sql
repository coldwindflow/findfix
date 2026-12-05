-- Removes the storage enforcement point and the Free Beta storage gate; restores the 028 usage measure and the 060 start_free_plan.
DROP TRIGGER IF EXISTS work_evidence_storage_quota ON work_evidence;
DROP TRIGGER IF EXISTS tenant_assets_storage_quota ON tenant_assets;
DROP TRIGGER IF EXISTS portfolio_images_storage_quota ON public_portfolio_images;
DROP FUNCTION IF EXISTS public.portfolio_images_storage_quota();
DROP FUNCTION IF EXISTS public.work_evidence_storage_quota();
DROP FUNCTION IF EXISTS public.tenant_assets_storage_quota();
DROP FUNCTION IF EXISTS public.my_storage_bytes();
DROP FUNCTION IF EXISTS public.storage_quota_check(uuid,bigint);
CREATE OR REPLACE FUNCTION public.platform_tenant_usage(p_tenant uuid) RETURNS TABLE(technicians integer,branches integer,jobs_this_month integer,storage_mb integer) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF public.platform_actor() IS NULL THEN RAISE EXCEPTION 'PLATFORM_FORBIDDEN' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT (SELECT count(*)::int FROM public.technicians x WHERE x.tenant_id=p_tenant),
  (SELECT count(*)::int FROM public.branches b WHERE b.tenant_id=p_tenant),
  (SELECT count(*)::int FROM public.jobs j JOIN public.tenants t ON t.id=j.tenant_id WHERE j.tenant_id=p_tenant AND (j.created_at AT TIME ZONE t.timezone)>=date_trunc('month',now() AT TIME ZONE t.timezone)),
  (SELECT COALESCE(ceil(sum(octet_length(e.photo))/1048576.0),0)::int FROM public.work_evidence e WHERE e.tenant_id=p_tenant);
END $$;
DROP FUNCTION IF EXISTS public.tenant_storage_bytes(uuid);
DROP POLICY IF EXISTS storage_authz_read ON tenant_assets;
REVOKE SELECT(tenant_id,size_bytes) ON tenant_assets FROM findfix_authz;
CREATE OR REPLACE FUNCTION public.start_free_plan(p_tenant uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE v_code text; plan record; pin uuid;
BEGIN
 -- Only the registration that created this tenant, in the same transaction, as its owner.
 IF public.request_context()->>'tenant' IS DISTINCT FROM p_tenant::text OR public.request_context()->>'role' IS DISTINCT FROM 'owner'
    OR public.request_context()->>'kind' IS DISTINCT FROM 'auth' OR public.request_context()->>'scope' IS DISTINCT FROM 'member-write'
    OR NOT EXISTS(SELECT 1 FROM public.tenants t WHERE t.id=p_tenant AND t.created_at=now()) THEN RAISE EXCEPTION 'FREE_PLAN_NOT_ALLOWED' USING ERRCODE='42501'; END IF;
 SELECT value#>>'{}' INTO v_code FROM public.platform_settings WHERE key='free_onboarding_plan_code';
 IF v_code IS NULL OR v_code='' THEN RETURN NULL; END IF;
 SELECT * INTO plan FROM public.plans p WHERE p.code=v_code;
 IF NOT FOUND THEN RAISE EXCEPTION 'FREE_PLAN_INVALID' USING ERRCODE='23514'; END IF;
 INSERT INTO public.subscriptions(tenant_id,plan_id,status,period_start,period_end,activation_basis,activation_reason,activated_at)
  VALUES(p_tenant,plan.id,'ACTIVE',now(),'infinity','FREE_PLAN','Free plan at business registration (no charge, no expiry)',now());
 SELECT plan_policy_version_id INTO pin FROM public.subscriptions WHERE tenant_id=p_tenant;
 INSERT INTO public.subscription_terms_history(tenant_id,plan_code,policy_version_id,reason,snapshot) VALUES(p_tenant,plan.code,pin,'PINNED',public.version_snapshot(pin));
 INSERT INTO public.subscription_events(tenant_id,actor_kind,actor_id,action,detail) VALUES(p_tenant,'system',NULL,'free_plan_started',jsonb_build_object('plan',plan.code,'basis','FREE_PLAN'));
 RETURN plan.code;
END $$;
DROP POLICY settings_write ON platform_settings;
CREATE POLICY settings_write ON platform_settings FOR UPDATE TO findfix_app
 USING(public.platform_role()='admin' AND key NOT IN ('authorized_channels','network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed','cdp_projection_active','rewards_approved','waitlist_collection_active','founding_applications_open','public_directory_active','policy_governance_active','real_billing_enabled'))
 WITH CHECK(public.platform_role()='admin' AND key NOT IN ('authorized_channels','network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed','cdp_projection_active','rewards_approved','waitlist_collection_active','founding_applications_open','public_directory_active','policy_governance_active','real_billing_enabled'));
DELETE FROM schema_migrations WHERE name='062_storage_policy_gate.sql';
