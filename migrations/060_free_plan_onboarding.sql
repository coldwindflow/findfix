-- FINDFIX-FINAL-COMMERCIAL-LAUNCH-001 Track A: automatic Free-plan onboarding at business registration (Fair Share Economy: free tools, no card, no trial expiry).
-- Additive. Reuses plans, governed PLAN policy versions (the subscription is pinned by subscription_pin), the subscriptions guard and the terms history.
--  * New activation basis FREE_PLAN: accepted ONLY for an ACTIVE, open-ended (period_end = infinity) subscription to an active plan whose governed price is 0.
--    A paid plan can never be activated through it (the guard re-checks on every activation change).
--  * public.start_free_plan(tenant): callable only for a tenant created in the current transaction by its own registration (owner context); it reads the
--    platform setting free_onboarding_plan_code. Without that setting nothing happens (existing behaviour); a setting that names a non-free or ungoverned plan
--    fails registration closed (no paid entitlement is ever granted by registration).
ALTER TABLE subscriptions DROP CONSTRAINT subscriptions_activation_basis_check;
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_activation_basis_check CHECK(activation_basis IN ('PAYMENT','TRIAL_APPROVED','GRANT','LEGACY','FREE_PLAN'));

CREATE OR REPLACE FUNCTION subscriptions_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE inv record; plan record; governed jsonb;
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.activation_basis='LEGACY' THEN RAISE EXCEPTION 'ACTIVATION_BASIS_INVALID' USING ERRCODE='23514'; END IF;
 ELSE
  IF NEW.tenant_id<>OLD.tenant_id THEN RAISE EXCEPTION 'SUBSCRIPTION_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF NOT ((OLD.status='TRIAL' AND NEW.status IN ('TRIAL','ACTIVE','SUSPENDED','CANCELLED'))
       OR (OLD.status='ACTIVE' AND NEW.status IN ('ACTIVE','SUSPENDED','CANCELLED'))
       OR (OLD.status='SUSPENDED' AND NEW.status IN ('SUSPENDED','ACTIVE','CANCELLED'))
       OR (OLD.status='CANCELLED' AND NEW.status IN ('CANCELLED','ACTIVE'))) THEN RAISE EXCEPTION 'SUBSCRIPTION_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  -- An entitlement-granting change (plan, longer period, or reviving a cancelled subscription) needs a fresh recorded basis.
  IF NEW.plan_id<>OLD.plan_id OR NEW.period_end>OLD.period_end OR (OLD.status='CANCELLED' AND NEW.status='ACTIVE') THEN
   IF NEW.activated_at IS NOT DISTINCT FROM OLD.activated_at OR NEW.activation_basis='LEGACY' THEN RAISE EXCEPTION 'ACTIVATION_BASIS_REQUIRED' USING ERRCODE='23514'; END IF;
  END IF;
 END IF;
 IF TG_OP='INSERT' OR NEW.activated_at IS DISTINCT FROM OLD.activated_at THEN
  SELECT * INTO plan FROM plans WHERE id=NEW.plan_id;
  IF NEW.activation_basis='PAYMENT' THEN
   SELECT * INTO inv FROM billing_invoices WHERE tenant_id=NEW.tenant_id AND id=NEW.activation_ref::uuid;
   IF NOT FOUND OR inv.status<>'PAID' OR inv.plan_id<>NEW.plan_id THEN RAISE EXCEPTION 'PAYMENT_NOT_VERIFIED' USING ERRCODE='23514'; END IF;
  ELSIF NEW.activation_basis='TRIAL_APPROVED' THEN
   IF plan.trial_days IS NULL OR NEW.status<>'TRIAL' THEN RAISE EXCEPTION 'TRIAL_NOT_CONFIGURED' USING ERRCODE='23514'; END IF;
  ELSIF NEW.activation_basis='GRANT' THEN
   IF coalesce(length(NEW.activation_reason),0)<5 OR NEW.activated_by IS NULL THEN RAISE EXCEPTION 'GRANT_REASON_REQUIRED' USING ERRCODE='23514'; END IF;
  ELSIF NEW.activation_basis='FREE_PLAN' THEN
   SELECT body INTO governed FROM public.policy_versions WHERE id=public.plan_version_in_force(plan.code);
   IF NOT plan.active OR plan.price_satang<>0 OR governed IS NULL OR coalesce((governed->>'price_satang')::bigint,-1)<>0
      OR NEW.status<>'ACTIVE' OR NEW.period_end<>'infinity'::timestamptz THEN RAISE EXCEPTION 'FREE_PLAN_INVALID' USING ERRCODE='23514'; END IF;
  ELSE
   RAISE EXCEPTION 'ACTIVATION_BASIS_INVALID' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;

-- The definer may insert only Free-plan subscriptions and their PINNED history row (nothing else).
GRANT INSERT ON subscriptions TO findfix_authz;
CREATE POLICY free_plan_authz_insert ON subscriptions FOR INSERT TO findfix_authz WITH CHECK(activation_basis='FREE_PLAN');
GRANT INSERT ON subscription_terms_history TO findfix_authz;
CREATE POLICY free_plan_authz_insert ON subscription_terms_history FOR INSERT TO findfix_authz WITH CHECK(reason='PINNED');

CREATE FUNCTION public.start_free_plan(p_tenant uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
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
ALTER FUNCTION public.start_free_plan(uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.start_free_plan(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.start_free_plan(uuid) TO findfix_app;

-- The provider's plan code at an agreement point (quotation selection runs in the consumer's network context, which cannot read the provider's
-- subscription). Returns only the plan code of a BUSINESS provider's tenant (NULL for an independent technician): used to select the commission schedule.
CREATE FUNCTION public.provider_plan_code(p_provider uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT pl.code FROM public.provider_profiles pp JOIN public.subscriptions s ON s.tenant_id=pp.owner_tenant_id JOIN public.plans pl ON pl.id=s.plan_id WHERE pp.id=p_provider
$$;
ALTER FUNCTION public.provider_plan_code(uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.provider_plan_code(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.provider_plan_code(uuid) TO findfix_app;
