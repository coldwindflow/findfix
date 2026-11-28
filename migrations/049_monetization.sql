-- M06 Phases F, G and H: centralized, versioned monetization on top of the EXISTING S09 plans/subscriptions.
-- Prices, features, quotas, fees, promotions and founding benefits are DATA in versioned policies (draft -> approved -> active, effective-dated, rollback by a new version, full history).
-- No value is invented here and real billing stays disabled (platform setting real_billing_enabled is owner-only and false). A subscription is PINNED to the plan terms in force when it
-- was activated (grandfathering); adopting newer terms needs the tenant's explicit consent. Marketplace fee policies can never apply to OWN jobs or internal assignment.
CREATE TABLE policy_versions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kind text NOT NULL CHECK(kind IN ('PLAN','MARKETPLACE_FEE','PROMOTION','FOUNDING_BENEFIT','USAGE_PRICE','PARTNER_REWARD')),
 policy_key text NOT NULL CHECK(policy_key ~ '^[a-z0-9_-]{2,60}$'), version integer NOT NULL CHECK(version>=0), status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','APPROVED','ACTIVE','ROLLED_BACK','REJECTED')),
 body jsonb NOT NULL CHECK(jsonb_typeof(body)='object' AND pg_column_size(body)<16384), note text CHECK(note IS NULL OR length(note)<=500),
 effective_from timestamptz, effective_to timestamptz, rollback_of uuid REFERENCES policy_versions(id),
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), approved_by uuid, approved_at timestamptz, activated_by uuid, activated_at timestamptz, rollback_reason text CHECK(rollback_reason IS NULL OR length(rollback_reason)<=300),
 UNIQUE(kind,policy_key,version), CHECK(effective_to IS NULL OR effective_from IS NULL OR effective_to>=effective_from),
 CHECK(approved_by IS NULL OR approved_by<>created_by),
 CHECK(status<>'ACTIVE' OR (effective_from IS NOT NULL AND approved_by IS NOT NULL AND activated_by IS NOT NULL)),
 EXCLUDE USING gist (kind WITH =, policy_key WITH =, tstzrange(effective_from,COALESCE(effective_to,'infinity'::timestamptz)) WITH &&) WHERE (status IN ('ACTIVE','ROLLED_BACK') AND effective_from IS NOT NULL)
);
CREATE TABLE policy_events (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), policy_id uuid NOT NULL REFERENCES policy_versions(id), action text NOT NULL CHECK(length(action) BETWEEN 2 AND 40), actor_id uuid, detail jsonb NOT NULL DEFAULT '{}'
);
CREATE TRIGGER policy_events_guard BEFORE UPDATE OR DELETE ON policy_events FOR EACH ROW EXECUTE FUNCTION append_only_guard();

CREATE FUNCTION public.policy_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF NEW.status<>'DRAFT' OR actor IS NULL OR NOT public.has_platform_scope('MONETIZATION_EDIT') THEN RAISE EXCEPTION 'POLICY_SCOPE_REQUIRED' USING ERRCODE='42501'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.kind<>OLD.kind OR NEW.policy_key<>OLD.policy_key OR NEW.version<>OLD.version OR NEW.created_by<>OLD.created_by OR NEW.created_at<>OLD.created_at THEN RAISE EXCEPTION 'POLICY_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF actor IS NULL THEN RAISE EXCEPTION 'POLICY_SCOPE_REQUIRED' USING ERRCODE='42501'; END IF;
 IF OLD.status='DRAFT' AND NEW.status='DRAFT' THEN
  IF NOT public.has_platform_scope('MONETIZATION_EDIT') THEN RAISE EXCEPTION 'POLICY_SCOPE_REQUIRED' USING ERRCODE='42501'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.body IS DISTINCT FROM OLD.body OR NEW.note IS DISTINCT FROM OLD.note THEN RAISE EXCEPTION 'POLICY_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF OLD.status='DRAFT' AND NEW.status IN ('APPROVED','REJECTED') THEN
  IF NOT public.has_platform_scope('MONETIZATION_APPROVE') OR NEW.approved_by IS DISTINCT FROM actor OR actor=OLD.created_by THEN RAISE EXCEPTION 'POLICY_APPROVAL_NOT_ALLOWED' USING ERRCODE='42501'; END IF;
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
 IF NEW.status=OLD.status AND NEW.effective_to IS NOT DISTINCT FROM OLD.effective_to THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'POLICY_TRANSITION_INVALID' USING ERRCODE='23514';
END $$;
CREATE TRIGGER policy_guard BEFORE INSERT OR UPDATE OR DELETE ON policy_versions FOR EACH ROW EXECUTE FUNCTION policy_guard();
ALTER TABLE policy_versions ENABLE ROW LEVEL SECURITY; ALTER TABLE policy_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE policy_events ENABLE ROW LEVEL SECURITY; ALTER TABLE policy_events FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_read ON policy_versions FOR SELECT TO findfix_app USING(public.platform_role() IN ('admin','support'));
CREATE POLICY platform_insert ON policy_versions FOR INSERT TO findfix_app WITH CHECK(public.platform_role()='admin');
CREATE POLICY platform_update ON policy_versions FOR UPDATE TO findfix_app USING(public.platform_role()='admin') WITH CHECK(public.platform_role()='admin');
CREATE POLICY platform_read ON policy_events FOR SELECT TO findfix_app USING(public.platform_role() IN ('admin','support'));
CREATE POLICY platform_insert ON policy_events FOR INSERT TO findfix_app WITH CHECK(public.platform_role()='admin');
-- Tenants read only ACTIVE versions of PLAN/PROMOTION/FOUNDING_BENEFIT that apply to them through definer functions below (never the draft pipeline).
GRANT SELECT ON policy_versions TO findfix_authz;
CREATE POLICY m06_authz_read ON policy_versions FOR SELECT TO findfix_authz USING(true);

-- The plan version in force at a moment (NULL when the plan has no governed version: legacy plans keep working unchanged).
CREATE FUNCTION public.plan_version_in_force(p_plan_code text, p_at timestamptz DEFAULT now()) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT id FROM public.policy_versions WHERE kind='PLAN' AND policy_key=p_plan_code AND status IN ('ACTIVE','ROLLED_BACK') AND effective_from<=p_at AND (effective_to IS NULL OR p_at<effective_to) ORDER BY version DESC LIMIT 1
$$;
ALTER FUNCTION public.plan_version_in_force(text,timestamptz) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.plan_version_in_force(text,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.plan_version_in_force(text,timestamptz) TO findfix_app;
GRANT SELECT ON plans TO findfix_authz;

-- Grandfathering: a subscription is pinned to the in-force plan terms when it starts or changes plan; later policy versions never change it without the tenant's consent.
ALTER TABLE subscriptions ADD COLUMN plan_policy_version_id uuid REFERENCES policy_versions(id);
CREATE FUNCTION public.subscription_pin() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE code text;
BEGIN
 IF TG_OP='INSERT' OR NEW.plan_id IS DISTINCT FROM OLD.plan_id THEN
  SELECT p.code INTO code FROM public.plans p WHERE p.id=NEW.plan_id;
  NEW.plan_policy_version_id:=public.plan_version_in_force(code);
 END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION public.subscription_pin() OWNER TO findfix_authz;
CREATE TRIGGER subscription_pin BEFORE INSERT OR UPDATE OF plan_id ON subscriptions FOR EACH ROW EXECUTE FUNCTION subscription_pin();
-- Every pin and every consented change leaves a historical snapshot (terms and price as agreed), so past terms can always be shown.
CREATE TABLE subscription_terms_history (
 tenant_id uuid NOT NULL REFERENCES tenants(id), seq bigint GENERATED ALWAYS AS IDENTITY, at timestamptz NOT NULL DEFAULT now(), plan_code text NOT NULL, policy_version_id uuid REFERENCES policy_versions(id),
 reason text NOT NULL CHECK(reason IN ('PINNED','GRANDFATHERED','UPGRADE_CONSENT','ADOPT_TERMS','DOWNGRADE','PROMOTION')), snapshot jsonb NOT NULL, consent_id uuid, PRIMARY KEY(tenant_id,seq)
);
CREATE TRIGGER subscription_terms_history_guard BEFORE UPDATE OR DELETE ON subscription_terms_history FOR EACH ROW EXECUTE FUNCTION append_only_guard();
CREATE TABLE terms_consents (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), kind text NOT NULL CHECK(kind IN ('UPGRADE','ADOPT_TERMS','DOWNGRADE')), from_policy_version_id uuid, to_policy_version_id uuid NOT NULL REFERENCES policy_versions(id),
 shown_price_satang integer CHECK(shown_price_satang IS NULL OR shown_price_satang>=0), consent_text text NOT NULL CHECK(length(consent_text) BETWEEN 5 AND 2000), consented_by uuid NOT NULL, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id)
);
CREATE TRIGGER terms_consents_guard BEFORE UPDATE OR DELETE ON terms_consents FOR EACH ROW EXECUTE FUNCTION append_only_guard();
SELECT public.m04_rls('terms_consents',ARRAY['owner','admin','accountant'],ARRAY['owner','admin']);
ALTER TABLE subscription_terms_history ENABLE ROW LEVEL SECURITY; ALTER TABLE subscription_terms_history FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON subscription_terms_history FOR SELECT TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='user' AND public.context_role() IN ('owner','admin','accountant'));
CREATE POLICY platform_read ON subscription_terms_history FOR SELECT TO findfix_app USING(public.platform_role() IN ('admin','support'));
CREATE POLICY platform_insert ON subscription_terms_history FOR INSERT TO findfix_app WITH CHECK(public.platform_role()='admin');
CREATE POLICY tenant_insert ON subscription_terms_history FOR INSERT TO findfix_app WITH CHECK(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='user' AND public.context_role() IN ('owner','admin'));
CREATE POLICY platform_read ON terms_consents FOR SELECT TO findfix_app USING(public.platform_role() IN ('admin','support'));

-- Usage metering: one event per (tenant, meter, source) so a retried command cannot consume twice; counters are per period.
CREATE TABLE usage_events (
 tenant_id uuid NOT NULL REFERENCES tenants(id), meter text NOT NULL CHECK(meter ~ '^[a-z0-9_]{2,40}$'), source_ref text NOT NULL CHECK(length(source_ref) BETWEEN 1 AND 120), qty integer NOT NULL CHECK(qty>0), period_start date NOT NULL, at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,meter,source_ref)
);
CREATE TABLE usage_counters (
 tenant_id uuid NOT NULL REFERENCES tenants(id), meter text NOT NULL, period_start date NOT NULL, qty bigint NOT NULL DEFAULT 0 CHECK(qty>=0), PRIMARY KEY(tenant_id,meter,period_start)
);
CREATE TRIGGER usage_events_guard BEFORE UPDATE OR DELETE ON usage_events FOR EACH ROW EXECUTE FUNCTION append_only_guard();
SELECT public.m04_rls('usage_events',ARRAY['owner','admin','accountant'],ARRAY[]::text[]);
SELECT public.m04_rls('usage_counters',ARRAY['owner','admin','accountant'],ARRAY[]::text[]);
GRANT SELECT,INSERT ON usage_events TO findfix_authz; GRANT SELECT,INSERT,UPDATE ON usage_counters TO findfix_authz;
CREATE POLICY m06_authz_all ON usage_events FOR ALL TO findfix_authz USING(true) WITH CHECK(true);
CREATE POLICY m06_authz_all ON usage_counters FOR ALL TO findfix_authz USING(true) WITH CHECK(true);
GRANT SELECT ON tenants TO findfix_authz;
-- Only this function writes usage (tenants cannot forge it): idempotent per source, serialized per tenant and meter, counted in the tenant's local month.
CREATE FUNCTION public.record_usage(p_meter text, p_ref text, p_qty integer DEFAULT 1) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE t uuid:=public.authenticated_tenant(); start date; n integer;
BEGIN
 IF t IS NULL OR public.request_context()->>'kind'<>'user' THEN RETURN false; END IF; -- metering is for tenant-user commands only
 PERFORM pg_advisory_xact_lock(hashtextextended('usage:'||t::text||':'||p_meter,0));
 SELECT date_trunc('month',now() AT TIME ZONE tz.timezone)::date INTO start FROM public.tenants tz WHERE tz.id=t;
 INSERT INTO public.usage_events(tenant_id,meter,source_ref,qty,period_start) VALUES(t,p_meter,p_ref,p_qty,start) ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n=0 THEN RETURN false; END IF;
 INSERT INTO public.usage_counters(tenant_id,meter,period_start,qty) VALUES(t,p_meter,start,p_qty) ON CONFLICT(tenant_id,meter,period_start) DO UPDATE SET qty=public.usage_counters.qty+EXCLUDED.qty;
 RETURN true;
END $$;
ALTER FUNCTION public.record_usage(text,text,integer) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.record_usage(text,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_usage(text,text,integer) TO findfix_app;

-- Promotions: one redemption per tenant per promotion (abuse protection), reversible, with the price snapshot that applied. Referral credits are eligibility records only (no payout exists).
CREATE TABLE promotion_redemptions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), policy_key text NOT NULL, policy_version_id uuid NOT NULL REFERENCES policy_versions(id), tenant_id uuid NOT NULL REFERENCES tenants(id), redeemed_by uuid NOT NULL, redeemed_at timestamptz NOT NULL DEFAULT now(),
 status text NOT NULL DEFAULT 'REDEEMED' CHECK(status IN ('REDEEMED','REVERSED')), snapshot jsonb NOT NULL, reversed_by uuid, reversed_at timestamptz, reversal_reason text CHECK(reversal_reason IS NULL OR length(reversal_reason)<=300),
 CHECK((status='REVERSED')=(reversed_at IS NOT NULL))
);
CREATE UNIQUE INDEX promotion_once_per_tenant ON promotion_redemptions(policy_key,tenant_id);
CREATE TABLE referral_credits (
 referred_tenant uuid PRIMARY KEY REFERENCES tenants(id), referrer_tenant uuid REFERENCES tenants(id), referrer_waitlist_entry uuid, code text NOT NULL CHECK(length(code) BETWEEN 4 AND 40), recorded_by uuid NOT NULL, at timestamptz NOT NULL DEFAULT now(),
 CHECK(referrer_tenant IS NULL OR referrer_tenant<>referred_tenant), CHECK(num_nonnulls(referrer_tenant,referrer_waitlist_entry)=1)
);
ALTER TABLE promotion_redemptions ENABLE ROW LEVEL SECURITY; ALTER TABLE promotion_redemptions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON promotion_redemptions FOR SELECT TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='user' AND public.context_role() IN ('owner','admin','accountant'));
CREATE POLICY tenant_insert ON promotion_redemptions FOR INSERT TO findfix_app WITH CHECK(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='user' AND public.context_role() IN ('owner','admin'));
CREATE POLICY platform_all ON promotion_redemptions FOR ALL TO findfix_app USING(public.platform_role()='admin') WITH CHECK(public.platform_role()='admin');
ALTER TABLE referral_credits ENABLE ROW LEVEL SECURITY; ALTER TABLE referral_credits FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_all ON referral_credits FOR ALL TO findfix_app USING(public.platform_role() IN ('admin','support')) WITH CHECK(public.platform_role()='admin');
