-- M06 Phase B: configurable Founding Member Program (the approved acquisition direction "Founding Technician 1000"). Nothing is hard-coded: capacity, eligibility and benefits are configuration;
-- benefits are a pinned FOUNDING_BENEFIT policy version (historical entitlement, grandfathered, newer terms need the member's consent). Counts shown anywhere are real stored rows.
CREATE TABLE founding_programs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120), status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','OPEN','CLOSED')),
 capacity integer CHECK(capacity IS NULL OR capacity>=1), eligibility jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(eligibility)='object'), benefit_policy_key text CHECK(benefit_policy_key IS NULL OR benefit_policy_key ~ '^[a-z0-9_-]{2,60}$'),
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), opened_at timestamptz, closed_at timestamptz
);
CREATE TABLE founding_applications (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), program_id uuid NOT NULL REFERENCES founding_programs(id), provider_id uuid NOT NULL REFERENCES provider_profiles(id),
 status text NOT NULL DEFAULT 'SUBMITTED' CHECK(status IN ('SUBMITTED','UNDER_REVIEW','APPROVED','REJECTED','WITHDRAWN')), statement text NOT NULL DEFAULT '' CHECK(length(statement)<=1000),
 referral_code text CHECK(referral_code IS NULL OR referral_code ~ '^[A-Z0-9]{8}$'), submitted_by uuid NOT NULL, submitted_at timestamptz NOT NULL DEFAULT now(), decided_by uuid, decided_at timestamptz, decision_note text CHECK(decision_note IS NULL OR length(decision_note)<=500),
 UNIQUE(program_id,provider_id), CHECK((status IN ('APPROVED','REJECTED'))=(decided_at IS NOT NULL))
);
CREATE TABLE founding_members (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), program_id uuid NOT NULL REFERENCES founding_programs(id), provider_id uuid NOT NULL REFERENCES provider_profiles(id), application_id uuid NOT NULL REFERENCES founding_applications(id),
 member_no integer NOT NULL CHECK(member_no>=1), benefit_policy_version_id uuid REFERENCES policy_versions(id), status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','SUSPENDED','ENDED')), joined_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(program_id,provider_id), UNIQUE(program_id,member_no)
);
CREATE TABLE founding_entitlement_history (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, member_id uuid NOT NULL REFERENCES founding_members(id), at timestamptz NOT NULL DEFAULT now(), action text NOT NULL CHECK(action IN ('GRANTED','CONSENTED_TO_NEWER','SUSPENDED','REINSTATED','ENDED')),
 policy_version_id uuid REFERENCES policy_versions(id), actor_id uuid, consent_text text CHECK(consent_text IS NULL OR length(consent_text)<=2000), detail jsonb NOT NULL DEFAULT '{}'
);
CREATE TRIGGER founding_history_guard BEFORE UPDATE OR DELETE ON founding_entitlement_history FOR EACH ROW EXECUTE FUNCTION append_only_guard();
-- Capacity is enforced where the row is written, serialized on the program row, so concurrent approvals cannot exceed it.
CREATE FUNCTION public.founding_member_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cap integer; used integer;
BEGIN
 SELECT capacity INTO cap FROM public.founding_programs WHERE id=NEW.program_id FOR UPDATE;
 IF cap IS NULL THEN RAISE EXCEPTION 'FOUNDING_CAPACITY_NOT_CONFIGURED' USING ERRCODE='23514'; END IF;
 SELECT count(*) INTO used FROM public.founding_members WHERE program_id=NEW.program_id AND status<>'ENDED';
 IF used>=cap THEN RAISE EXCEPTION 'FOUNDING_CAPACITY_FULL' USING ERRCODE='23514'; END IF;
 NEW.member_no:=COALESCE((SELECT max(member_no) FROM public.founding_members WHERE program_id=NEW.program_id),0)+1;
 RETURN NEW;
END $$;
CREATE TRIGGER founding_member_guard BEFORE INSERT ON founding_members FOR EACH ROW EXECUTE FUNCTION founding_member_guard();

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['founding_programs','founding_applications','founding_members','founding_entitlement_history'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY platform_read ON %I FOR SELECT TO findfix_app USING(public.platform_role() IN (''admin'',''support'') AND public.has_platform_scope(''FOUNDING_ADMIN''))',t);
  EXECUTE format('CREATE POLICY platform_write ON %I FOR ALL TO findfix_app USING(public.platform_role()=''admin'' AND public.has_platform_scope(''FOUNDING_ADMIN'')) WITH CHECK(public.platform_role()=''admin'' AND public.has_platform_scope(''FOUNDING_ADMIN''))',t);
 END LOOP;
END $$;
-- The acting person for an application (tenant user or network user).
CREATE FUNCTION public.net_actor_or_user() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT COALESCE(public.net_actor(),(public.request_context()->>'user')::uuid) $$;
GRANT EXECUTE ON FUNCTION public.net_actor_or_user() TO findfix_app;
-- Providers see the programs that are open, their own applications and their own membership; they can submit and withdraw their own application only.
CREATE POLICY provider_read ON founding_programs FOR SELECT TO findfix_app USING(status='OPEN' AND (public.request_context()->>'kind' IN ('user','network')));
CREATE POLICY provider_read ON founding_applications FOR SELECT TO findfix_app USING(provider_id=ANY(public.net_providers(false)));
CREATE POLICY provider_insert ON founding_applications FOR INSERT TO findfix_app WITH CHECK(provider_id=ANY(public.net_providers(true)) AND status='SUBMITTED' AND submitted_by=public.net_actor_or_user());
CREATE POLICY provider_withdraw ON founding_applications FOR UPDATE TO findfix_app USING(provider_id=ANY(public.net_providers(true)) AND status IN ('SUBMITTED','UNDER_REVIEW')) WITH CHECK(provider_id=ANY(public.net_providers(true)) AND status='WITHDRAWN');
CREATE POLICY provider_read ON founding_members FOR SELECT TO findfix_app USING(provider_id=ANY(public.net_providers(false)));
CREATE POLICY provider_read ON founding_entitlement_history FOR SELECT TO findfix_app USING(member_id IN (SELECT id FROM founding_members WHERE provider_id=ANY(public.net_providers(false))));
CREATE POLICY provider_consent ON founding_entitlement_history FOR INSERT TO findfix_app WITH CHECK(action='CONSENTED_TO_NEWER' AND member_id IN (SELECT id FROM founding_members WHERE provider_id=ANY(public.net_providers(true))));
CREATE POLICY provider_repin ON founding_members FOR UPDATE TO findfix_app USING(provider_id=ANY(public.net_providers(true)) AND status='ACTIVE') WITH CHECK(provider_id=ANY(public.net_providers(true)) AND status='ACTIVE');
-- Public, anonymous statistics: counts of real rows, only for an OPEN program, through a narrow definer function.
GRANT SELECT ON founding_programs,founding_members TO findfix_authz;
CREATE POLICY m06_authz_read ON founding_programs FOR SELECT TO findfix_authz USING(true);
CREATE POLICY m06_authz_read ON founding_members FOR SELECT TO findfix_authz USING(true);
CREATE FUNCTION public.founding_public_stats() RETURNS TABLE(open boolean, capacity integer, members integer, name text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT true, p.capacity, (SELECT count(*)::int FROM public.founding_members m WHERE m.program_id=p.id AND m.status<>'ENDED'), p.name
   FROM public.founding_programs p WHERE p.status='OPEN' AND COALESCE((SELECT value='true'::jsonb FROM public.platform_settings WHERE key='founding_applications_open'),false) ORDER BY p.opened_at DESC NULLS LAST LIMIT 1
$$;
ALTER FUNCTION public.founding_public_stats() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.founding_public_stats() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.founding_public_stats() TO findfix_app;

-- Tenant-side readers of policy terms (tenants may not read the policy pipeline itself): pinned plan terms, the version now in force for the tenant's plan, and a founding overlay.
GRANT SELECT ON subscriptions,provider_profiles,founding_applications TO findfix_authz;
CREATE POLICY m06_authz_read ON founding_applications FOR SELECT TO findfix_authz USING(true);
DO $$ BEGIN BEGIN CREATE POLICY m06_authz_read ON provider_profiles FOR SELECT TO findfix_authz USING(true); EXCEPTION WHEN duplicate_object THEN NULL; END; END $$;
CREATE FUNCTION public.tenant_plan_terms() RETURNS TABLE(pinned_id uuid, pinned_version integer, pinned_body jsonb, pinned_from timestamptz, inforce_id uuid, inforce_version integer, inforce_body jsonb) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT pv.id,pv.version,pv.body,pv.effective_from,nv.id,nv.version,nv.body
   FROM public.subscriptions s JOIN public.plans p ON p.id=s.plan_id
   LEFT JOIN public.policy_versions pv ON pv.id=s.plan_policy_version_id
   LEFT JOIN public.policy_versions nv ON nv.id=public.plan_version_in_force(p.code)
  WHERE s.tenant_id=public.authenticated_tenant()
$$;
CREATE FUNCTION public.tenant_founding_overlay() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE(jsonb_agg(pv.body),'[]'::jsonb) FROM public.founding_members m JOIN public.provider_profiles p ON p.id=m.provider_id JOIN public.policy_versions pv ON pv.id=m.benefit_policy_version_id
  WHERE p.owner_tenant_id=public.authenticated_tenant() AND m.status='ACTIVE'
$$;
CREATE FUNCTION public.promotion_in_force(p_key text) RETURNS TABLE(id uuid, version integer, body jsonb) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT id,version,body FROM public.policy_versions WHERE kind='PROMOTION' AND policy_key=p_key AND status='ACTIVE' AND effective_from<=now() AND (effective_to IS NULL OR now()<effective_to) ORDER BY version DESC LIMIT 1
$$;
CREATE FUNCTION public.promotions_in_force() RETURNS TABLE(id uuid, policy_key text, version integer, body jsonb) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT id,policy_key,version,body FROM public.policy_versions WHERE kind='PROMOTION' AND status='ACTIVE' AND effective_from<=now() AND (effective_to IS NULL OR now()<effective_to)
$$;
CREATE FUNCTION public.version_snapshot(p_id uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT jsonb_build_object('id',id,'kind',kind,'policy_key',policy_key,'version',version,'body',body,'effective_from',effective_from) FROM public.policy_versions WHERE id=p_id AND status IN ('ACTIVE','ROLLED_BACK')
$$;
ALTER FUNCTION public.tenant_plan_terms() OWNER TO findfix_authz; ALTER FUNCTION public.tenant_founding_overlay() OWNER TO findfix_authz; ALTER FUNCTION public.promotion_in_force(text) OWNER TO findfix_authz;
ALTER FUNCTION public.promotions_in_force() OWNER TO findfix_authz; ALTER FUNCTION public.version_snapshot(uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.tenant_plan_terms(),public.tenant_founding_overlay(),public.promotion_in_force(text),public.promotions_in_force(),public.version_snapshot(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.tenant_plan_terms(),public.tenant_founding_overlay(),public.promotion_in_force(text),public.promotions_in_force(),public.version_snapshot(uuid) TO findfix_app;
CREATE FUNCTION public.benefit_in_force(p_key text) RETURNS TABLE(id uuid, version integer, body jsonb) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT id,version,body FROM public.policy_versions WHERE kind='FOUNDING_BENEFIT' AND policy_key=p_key AND status='ACTIVE' AND effective_from<=now() AND (effective_to IS NULL OR now()<effective_to) ORDER BY version DESC LIMIT 1
$$;
ALTER FUNCTION public.benefit_in_force(text) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.benefit_in_force(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.benefit_in_force(text) TO findfix_app;
CREATE FUNCTION public.policy_versions_for_plan(p_code text) RETURNS TABLE(id uuid, version integer, body jsonb) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT id,version,body FROM public.policy_versions WHERE id=public.plan_version_in_force(p_code)
$$;
ALTER FUNCTION public.policy_versions_for_plan(text) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.policy_versions_for_plan(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.policy_versions_for_plan(text) TO findfix_app;
-- A tenant owner cannot UPDATE its subscription (M04); consented adoption of newer plan terms goes through this narrow function: only the version in force for the tenant's own plan, only forward.
GRANT UPDATE(plan_policy_version_id,version,updated_at) ON subscriptions TO findfix_authz;
CREATE POLICY m06_authz_update ON subscriptions FOR UPDATE TO findfix_authz USING(true) WITH CHECK(true);
CREATE FUNCTION public.adopt_plan_terms(p_version uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE t uuid:=public.authenticated_tenant(); cur integer; nxt integer; inforce uuid;
BEGIN
 IF t IS NULL OR public.request_context()->>'kind'<>'user' OR public.context_role() NOT IN ('owner','admin') THEN RAISE EXCEPTION 'POLICY_ACTIVATION_NOT_ALLOWED' USING ERRCODE='42501'; END IF;
 SELECT pv.version,public.plan_version_in_force(p.code) INTO cur,inforce FROM public.subscriptions s JOIN public.plans p ON p.id=s.plan_id LEFT JOIN public.policy_versions pv ON pv.id=s.plan_policy_version_id WHERE s.tenant_id=t FOR UPDATE OF s;
 SELECT version INTO nxt FROM public.policy_versions WHERE id=p_version;
 IF inforce IS DISTINCT FROM p_version OR nxt IS NULL OR (cur IS NOT NULL AND nxt<=cur) THEN RETURN false; END IF;
 UPDATE public.subscriptions SET plan_policy_version_id=p_version,version=version+1,updated_at=now() WHERE tenant_id=t;
 RETURN true;
END $$;
ALTER FUNCTION public.adopt_plan_terms(uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.adopt_plan_terms(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.adopt_plan_terms(uuid) TO findfix_app;
-- Redemption caps count across all tenants, which RLS hides from a tenant: a narrow definer returns only the number.
GRANT SELECT ON promotion_redemptions TO findfix_authz;
CREATE POLICY m06_authz_read ON promotion_redemptions FOR SELECT TO findfix_authz USING(true);
CREATE FUNCTION public.promotion_redemption_count(p_key text) RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT count(*)::int FROM public.promotion_redemptions WHERE policy_key=p_key AND status='REDEEMED'
$$;
ALTER FUNCTION public.promotion_redemption_count(text) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.promotion_redemption_count(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.promotion_redemption_count(text) TO findfix_app;
