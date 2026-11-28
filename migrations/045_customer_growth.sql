-- M05 Phases C and D: tenant customer growth (segments, campaigns on the EXISTING notification pipeline) and attribution/partner growth.
-- Tenant CRM stays tenant-scoped: nothing here reads or writes the platform CDP and no audience leaves the tenant. Promotional delivery is already inactive in the
-- notification pipeline and stays so; every campaign message is re-checked at SEND time (campaign state, kill switch, withdrawal, consent, frequency, quiet hours).
-- No policy value is invented: caps, quiet hours and attribution windows are NULL until configured. Reward payouts do not exist; eligibility needs a platform approval flag.
INSERT INTO platform_settings(key,value) VALUES('rewards_approved','false');
DROP POLICY settings_write ON platform_settings;
CREATE POLICY settings_write ON platform_settings FOR UPDATE TO findfix_app USING(public.platform_role()='admin' AND key NOT IN ('authorized_channels','network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed','cdp_projection_active','rewards_approved')) WITH CHECK(public.platform_role()='admin' AND key NOT IN ('authorized_channels','network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed','cdp_projection_active','rewards_approved'));

CREATE TABLE growth_settings (
 tenant_id uuid PRIMARY KEY REFERENCES tenants(id), kill_switch boolean NOT NULL DEFAULT false, quiet_start_min integer CHECK(quiet_start_min IS NULL OR quiet_start_min BETWEEN 0 AND 1439), quiet_end_min integer CHECK(quiet_end_min IS NULL OR quiet_end_min BETWEEN 0 AND 1439),
 frequency_cap_days integer CHECK(frequency_cap_days IS NULL OR frequency_cap_days BETWEEN 1 AND 365), attribution_window_days integer CHECK(attribution_window_days IS NULL OR attribution_window_days BETWEEN 1 AND 365),
 updated_by uuid, updated_at timestamptz NOT NULL DEFAULT now(), CHECK((quiet_start_min IS NULL)=(quiet_end_min IS NULL))
);
CREATE TABLE growth_segments (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120), kind text NOT NULL CHECK(kind IN ('SERVICE_DUE','INACTIVE','REPEAT','QUOTE_FOLLOW_UP')),
 params jsonb NOT NULL CHECK(jsonb_typeof(params)='object'), active boolean NOT NULL DEFAULT true, created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id)
);
CREATE TABLE campaigns (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120), segment_id uuid NOT NULL,
 channel text NOT NULL CHECK(channel IN ('EMAIL','SMS')), classification text NOT NULL CHECK(classification IN ('service_reminder','promotional')), purpose text NOT NULL CHECK(length(purpose) BETWEEN 2 AND 60),
 subject text NOT NULL DEFAULT '' CHECK(length(subject)<=200), body text NOT NULL CHECK(length(body) BETWEEN 1 AND 1000),
 status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','SCHEDULED','COMPLETED','CANCELLED','KILLED')), scheduled_at timestamptz, launched_by uuid, launched_at timestamptz, ended_reason text CHECK(length(ended_reason)<=300),
 version integer NOT NULL DEFAULT 1, created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,segment_id) REFERENCES growth_segments(tenant_id,id)
);
CREATE TABLE campaign_recipients (
 tenant_id uuid NOT NULL, campaign_id uuid NOT NULL, customer_id uuid NOT NULL, notification_id uuid, planned_at timestamptz NOT NULL DEFAULT now(), skipped_reason text CHECK(length(skipped_reason)<=60),
 PRIMARY KEY(tenant_id,campaign_id,customer_id), FOREIGN KEY(tenant_id,campaign_id) REFERENCES campaigns(tenant_id,id), FOREIGN KEY(tenant_id,customer_id) REFERENCES customers(tenant_id,id)
);
CREATE TABLE partners (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120), kind text NOT NULL CHECK(kind IN ('REFERRAL_PARTNER','CHANNEL_PARTNER','OTHER')), active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id)
);
CREATE TABLE referral_codes (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), code text NOT NULL CHECK(code ~ '^[A-Za-z0-9_-]{4,40}$'), referrer_customer_id uuid, partner_id uuid, active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,code), FOREIGN KEY(tenant_id,referrer_customer_id) REFERENCES customers(tenant_id,id), FOREIGN KEY(tenant_id,partner_id) REFERENCES partners(tenant_id,id), CHECK(num_nonnulls(referrer_customer_id,partner_id)=1)
);
-- Customer acquisition source: separate from the immutable job source. One current attribution per customer; corrections append history with a reason.
CREATE TABLE acquisition_attributions (
 tenant_id uuid NOT NULL, customer_id uuid NOT NULL, source_kind text NOT NULL CHECK(source_kind IN ('DIRECT','STOREFRONT','CAMPAIGN','REFERRAL','PARTNER','OTHER')), campaign_id uuid, referral_code_id uuid, partner_id uuid,
 evidence jsonb NOT NULL DEFAULT '{}', last_reason text NOT NULL DEFAULT 'first record' CHECK(length(last_reason) BETWEEN 3 AND 300), recorded_by uuid NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1, PRIMARY KEY(tenant_id,customer_id),
 FOREIGN KEY(tenant_id,customer_id) REFERENCES customers(tenant_id,id), FOREIGN KEY(tenant_id,campaign_id) REFERENCES campaigns(tenant_id,id), FOREIGN KEY(tenant_id,referral_code_id) REFERENCES referral_codes(tenant_id,id), FOREIGN KEY(tenant_id,partner_id) REFERENCES partners(tenant_id,id),
 CHECK((source_kind='CAMPAIGN')=(campaign_id IS NOT NULL)), CHECK((source_kind='REFERRAL')=(referral_code_id IS NOT NULL)), CHECK((source_kind='PARTNER')=(partner_id IS NOT NULL))
);
CREATE TABLE acquisition_attribution_events (
 tenant_id uuid NOT NULL, seq bigint GENERATED ALWAYS AS IDENTITY, at timestamptz NOT NULL DEFAULT now(), customer_id uuid NOT NULL, action text NOT NULL CHECK(action IN ('RECORDED','CORRECTED')), previous jsonb, current jsonb NOT NULL, reason text NOT NULL CHECK(length(reason) BETWEEN 3 AND 300), actor_id uuid NOT NULL, PRIMARY KEY(tenant_id,seq)
);
-- A conversion links ONE job to the touch that earned it (never rewrites the job source). Each job converts at most once; the rule used is recorded.
CREATE TABLE conversions (
 tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), job_id uuid NOT NULL, customer_id uuid NOT NULL, kind text NOT NULL CHECK(kind IN ('CAMPAIGN','REFERRAL','PARTNER','ORIGINAL_BUSINESS_REPEAT')),
 campaign_id uuid, referral_code_id uuid, partner_id uuid, rule text NOT NULL CHECK(length(rule)<=200), recorded_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,job_id), FOREIGN KEY(tenant_id,job_id) REFERENCES jobs(tenant_id,id)
);
CREATE TABLE reward_policies (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120), trigger_kind text NOT NULL CHECK(trigger_kind IN ('REFERRAL','PARTNER','CAMPAIGN')),
 amount_satang integer CHECK(amount_satang IS NULL OR amount_satang>=0), status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','ACTIVE','RETIRED')), approved_by uuid, approved_at timestamptz, created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id)
);
CREATE TABLE reward_eligibility (
 tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), policy_id uuid NOT NULL, conversion_id uuid NOT NULL, customer_id uuid NOT NULL, kind text NOT NULL CHECK(kind IN ('ELIGIBLE','REVERSAL')), amount_satang integer NOT NULL CHECK(amount_satang>=0),
 reverses_id uuid, reason text CHECK(length(reason)<=300), recorded_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,policy_id) REFERENCES reward_policies(tenant_id,id), FOREIGN KEY(tenant_id,conversion_id) REFERENCES conversions(tenant_id,id),
 FOREIGN KEY(tenant_id,reverses_id) REFERENCES reward_eligibility(tenant_id,id), CHECK((kind='REVERSAL')=(reverses_id IS NOT NULL AND reason IS NOT NULL))
);
CREATE UNIQUE INDEX reward_one_per_conversion ON reward_eligibility(tenant_id,policy_id,conversion_id) WHERE kind='ELIGIBLE';
CREATE UNIQUE INDEX reward_one_reversal ON reward_eligibility(tenant_id,reverses_id) WHERE kind='REVERSAL';
SELECT public.m04_rls('growth_settings',ARRAY['owner','admin'],ARRAY['owner','admin']);
SELECT public.m04_rls('growth_segments',ARRAY['owner','admin','dispatcher'],ARRAY['owner','admin']);
SELECT public.m04_rls('campaigns',ARRAY['owner','admin','dispatcher'],ARRAY['owner','admin']);
SELECT public.m04_rls('campaign_recipients',ARRAY['owner','admin','dispatcher'],ARRAY['owner','admin']);
SELECT public.m04_rls('partners',ARRAY['owner','admin','accountant'],ARRAY['owner','admin']);
SELECT public.m04_rls('referral_codes',ARRAY['owner','admin','dispatcher','accountant'],ARRAY['owner','admin']);
SELECT public.m04_rls('acquisition_attributions',ARRAY['owner','admin','dispatcher','accountant'],ARRAY['owner','admin','dispatcher']);
SELECT public.m04_rls('acquisition_attribution_events',ARRAY['owner','admin','accountant'],ARRAY['owner','admin','dispatcher']);
SELECT public.m04_rls('conversions',ARRAY['owner','admin','accountant'],ARRAY['owner','admin']);
SELECT public.m04_rls('reward_policies',ARRAY['owner','admin','accountant'],ARRAY['owner','admin']);
SELECT public.m04_rls('reward_eligibility',ARRAY['owner','admin','accountant'],ARRAY['owner','admin']);
-- The notification worker (system scope 'notify') re-checks campaign state, kill switch and frequency at send time.
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['campaigns','growth_settings','campaign_recipients'] LOOP
  EXECUTE format('CREATE POLICY notify_read ON %I FOR SELECT TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>''kind''=''system'' AND public.request_context()->>''scope''=''notify'')',t);
 END LOOP;
END $$;
CREATE TRIGGER attribution_events_guard BEFORE UPDATE OR DELETE ON acquisition_attribution_events FOR EACH ROW EXECUTE FUNCTION append_only_guard();
CREATE TRIGGER reward_eligibility_guard BEFORE UPDATE OR DELETE ON reward_eligibility FOR EACH ROW EXECUTE FUNCTION append_only_guard();
CREATE TRIGGER conversions_guard BEFORE UPDATE OR DELETE ON conversions FOR EACH ROW EXECUTE FUNCTION append_only_guard();
-- Campaign state machine; content is frozen once scheduled.
CREATE FUNCTION campaigns_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF OLD.status<>'DRAFT' AND (NEW.segment_id<>OLD.segment_id OR NEW.channel<>OLD.channel OR NEW.classification<>OLD.classification OR NEW.purpose<>OLD.purpose OR NEW.subject<>OLD.subject OR NEW.body<>OLD.body OR NEW.scheduled_at IS DISTINCT FROM OLD.scheduled_at) THEN RAISE EXCEPTION 'CAMPAIGN_FROZEN' USING ERRCODE='23514'; END IF;
 IF OLD.status IN ('COMPLETED','CANCELLED','KILLED') AND NEW.status<>OLD.status THEN RAISE EXCEPTION 'CAMPAIGN_STATE_FINAL' USING ERRCODE='23514'; END IF;
 IF NEW.status<>OLD.status AND NOT ((OLD.status='DRAFT' AND NEW.status IN ('SCHEDULED','CANCELLED')) OR (OLD.status='SCHEDULED' AND NEW.status IN ('COMPLETED','CANCELLED','KILLED'))) THEN RAISE EXCEPTION 'CAMPAIGN_STATE_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER campaigns_guard BEFORE UPDATE ON campaigns FOR EACH ROW EXECUTE FUNCTION campaigns_guard();
-- Reward policies cannot be ACTIVE unless the platform approved rewards (owner-only flag) and the policy has an explicit amount and an approver; there is no payout table.
CREATE FUNCTION reward_policies_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF NEW.status='ACTIVE' AND (TG_OP='INSERT' OR OLD.status<>'ACTIVE') THEN
  IF NOT COALESCE((SELECT value='true'::jsonb FROM public.platform_settings WHERE key='rewards_approved'),false) THEN RAISE EXCEPTION 'REWARDS_NOT_APPROVED' USING ERRCODE='23514'; END IF;
  IF NEW.amount_satang IS NULL OR NEW.approved_by IS NULL OR NEW.approved_at IS NULL THEN RAISE EXCEPTION 'REWARD_POLICY_INCOMPLETE' USING ERRCODE='23514'; END IF;
 END IF;
 IF TG_OP='UPDATE' AND OLD.status<>'DRAFT' AND (NEW.amount_satang IS DISTINCT FROM OLD.amount_satang OR NEW.trigger_kind<>OLD.trigger_kind) THEN RAISE EXCEPTION 'REWARD_POLICY_FROZEN' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION reward_policies_guard() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION reward_policies_guard() FROM PUBLIC;
GRANT SELECT ON platform_settings TO findfix_authz;
CREATE TRIGGER reward_policies_guard BEFORE INSERT OR UPDATE ON reward_policies FOR EACH ROW EXECUTE FUNCTION reward_policies_guard();
-- Attribution of the acquisition source is recorded once and corrected only with history.
CREATE FUNCTION acquisition_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 INSERT INTO acquisition_attribution_events(tenant_id,customer_id,action,previous,current,reason,actor_id) VALUES(NEW.tenant_id,NEW.customer_id,CASE WHEN TG_OP='INSERT' THEN 'RECORDED' ELSE 'CORRECTED' END,
   CASE WHEN TG_OP='UPDATE' THEN to_jsonb(OLD)-'evidence' END,to_jsonb(NEW)-'evidence',NEW.last_reason,NEW.recorded_by);
 RETURN NEW;
END $$;
CREATE TRIGGER acquisition_guard AFTER INSERT OR UPDATE ON acquisition_attributions FOR EACH ROW EXECUTE FUNCTION acquisition_guard();
