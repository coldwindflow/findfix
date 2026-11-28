-- M06 Phase A and H (scopes): pre-launch acquisition backend. Waitlist, privacy notices, consent history, referral attribution, platform admin scopes.
-- Public collection is INACTIVE by default (owner-only setting waitlist_collection_active); nothing is collected, sent or exposed until the Founder enables it in an approved environment.
-- Personal data is minimal (name, one contact, optional province/trade), contact values are only readable by platform administrators holding the WAITLIST_ADMIN scope,
-- duplicates are detected by a keyed hash, optional marketing consent is separate from the required processing consent, and every consent change is appended to a history.
INSERT INTO platform_settings(key,value) VALUES('waitlist_collection_active','false'),('founding_applications_open','false'),('public_directory_active','false'),('policy_governance_active','false'),('real_billing_enabled','false');
DROP POLICY settings_write ON platform_settings;
CREATE POLICY settings_write ON platform_settings FOR UPDATE TO findfix_app
 USING(public.platform_role()='admin' AND key NOT IN ('authorized_channels','network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed','cdp_projection_active','rewards_approved','waitlist_collection_active','founding_applications_open','public_directory_active','policy_governance_active','real_billing_enabled'))
 WITH CHECK(public.platform_role()='admin' AND key NOT IN ('authorized_channels','network_active','kyc_process_approved','max_transfer_hops','synthetic_verification_allowed','cdp_projection_active','rewards_approved','waitlist_collection_active','founding_applications_open','public_directory_active','policy_governance_active','real_billing_enabled'));

-- Scoped platform administration: a role alone no longer grants sensitive acquisition/monetization operations.
CREATE TABLE platform_admin_scopes (
 user_id uuid NOT NULL REFERENCES platform_admins(user_id), scope text NOT NULL CHECK(scope IN ('WAITLIST_ADMIN','FOUNDING_ADMIN','VERIFICATION_ADMIN','MODERATION_ADMIN','MONETIZATION_EDIT','MONETIZATION_APPROVE','MONETIZATION_ACTIVATE','ADMIN_SCOPES')),
 granted_by uuid, granted_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,scope)
);
ALTER TABLE platform_admin_scopes ENABLE ROW LEVEL SECURITY; ALTER TABLE platform_admin_scopes FORCE ROW LEVEL SECURITY;
CREATE FUNCTION public.has_platform_scope(p_scope text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.platform_admin_scopes s WHERE s.user_id=public.platform_actor() AND s.scope=p_scope)
$$;
ALTER FUNCTION public.has_platform_scope(text) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.has_platform_scope(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_platform_scope(text) TO findfix_app;
CREATE POLICY platform_read ON platform_admin_scopes FOR SELECT TO findfix_app USING(public.platform_actor() IS NOT NULL);
CREATE POLICY platform_write ON platform_admin_scopes FOR ALL TO findfix_app USING(public.platform_role()='admin' AND public.has_platform_scope('ADMIN_SCOPES')) WITH CHECK(public.platform_role()='admin' AND public.has_platform_scope('ADMIN_SCOPES'));
GRANT SELECT ON platform_admin_scopes TO findfix_authz;
CREATE POLICY m06_authz_read ON platform_admin_scopes FOR SELECT TO findfix_authz USING(true);

-- Privacy notices are platform configuration. A notice must be ACTIVE (and its text approved by the Founder/legal) before the form can accept anything.
CREATE TABLE privacy_notices (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), purpose text NOT NULL CHECK(purpose IN ('WAITLIST_PROCESSING','WAITLIST_MARKETING')), version integer NOT NULL CHECK(version>=1), locale text NOT NULL DEFAULT 'th' CHECK(locale ~ '^[a-z]{2}$'),
 body text NOT NULL CHECK(length(body) BETWEEN 10 AND 8000), status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','ACTIVE','RETIRED')), created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), activated_by uuid, activated_at timestamptz,
 UNIQUE(purpose,version), CHECK((status='DRAFT')=(activated_at IS NULL))
);
CREATE UNIQUE INDEX privacy_notice_one_active ON privacy_notices(purpose) WHERE status='ACTIVE';
CREATE TABLE waitlist_entries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kind text NOT NULL CHECK(kind IN ('TECHNICIAN','BUSINESS')), display_name text CHECK(display_name IS NULL OR length(display_name) BETWEEN 1 AND 120),
 contact_kind text CHECK(contact_kind IN ('EMAIL','PHONE')), contact_value text CHECK(contact_value IS NULL OR length(contact_value) BETWEEN 5 AND 254), contact_hash text UNIQUE CHECK(contact_hash IS NULL OR contact_hash ~ '^[0-9a-f]{64}$'),
 province text CHECK(province IS NULL OR length(province) BETWEEN 2 AND 60), trade text CHECK(trade IS NULL OR length(trade) BETWEEN 2 AND 60),
 status text NOT NULL DEFAULT 'NEW' CHECK(status IN ('NEW','CONTACTED','INVITED','CLOSED')), source jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(source)='object' AND pg_column_size(source)<1024),
 ref_code text NOT NULL UNIQUE CHECK(ref_code ~ '^[A-Z0-9]{8}$'), referred_by uuid REFERENCES waitlist_entries(id), manage_token_hash text UNIQUE,
 created_at timestamptz NOT NULL DEFAULT now(), erased_at timestamptz,
 CHECK(erased_at IS NULL OR (display_name IS NULL AND contact_value IS NULL AND contact_hash IS NULL AND manage_token_hash IS NULL)),
 CHECK(erased_at IS NOT NULL OR (display_name IS NOT NULL AND contact_value IS NOT NULL AND contact_hash IS NOT NULL AND contact_kind IS NOT NULL))
);
CREATE INDEX waitlist_referred ON waitlist_entries(referred_by) WHERE referred_by IS NOT NULL;
CREATE TABLE waitlist_consents (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, entry_id uuid NOT NULL REFERENCES waitlist_entries(id), purpose text NOT NULL CHECK(purpose IN ('WAITLIST_PROCESSING','WAITLIST_MARKETING')), status text NOT NULL CHECK(status IN ('GRANTED','WITHDRAWN')),
 notice_id uuid REFERENCES privacy_notices(id), via text NOT NULL CHECK(via IN ('FORM','MANAGE','ADMIN')), at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX waitlist_consents_entry ON waitlist_consents(entry_id,seq);
CREATE TRIGGER waitlist_consents_guard BEFORE UPDATE OR DELETE ON waitlist_consents FOR EACH ROW EXECUTE FUNCTION append_only_guard();
-- Erasure and export requests are recorded without personal data.
CREATE TABLE waitlist_events (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), entry_id uuid, action text NOT NULL CHECK(length(action) BETWEEN 2 AND 60), actor text NOT NULL CHECK(actor IN ('SUBJECT','PLATFORM','SYSTEM')), actor_id uuid, detail jsonb NOT NULL DEFAULT '{}'
);
CREATE TRIGGER waitlist_events_guard BEFORE UPDATE OR DELETE ON waitlist_events FOR EACH ROW EXECUTE FUNCTION append_only_guard();

-- Access: the public form and the data-subject manage flow run under a signed system context (scope 'waitlist'); administration needs a platform session AND the WAITLIST_ADMIN scope.
ALTER TABLE privacy_notices ENABLE ROW LEVEL SECURITY; ALTER TABLE privacy_notices FORCE ROW LEVEL SECURITY;
CREATE POLICY public_read ON privacy_notices FOR SELECT TO findfix_app USING(status='ACTIVE' AND public.request_context()->>'kind'='system' AND public.request_context()->>'scope'='waitlist');
CREATE POLICY admin_all ON privacy_notices FOR ALL TO findfix_app USING(public.platform_role() IN ('admin','support') AND public.has_platform_scope('WAITLIST_ADMIN')) WITH CHECK(public.platform_role()='admin' AND public.has_platform_scope('WAITLIST_ADMIN'));
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['waitlist_entries','waitlist_consents','waitlist_events'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY system_rw ON %I FOR ALL TO findfix_app USING(public.request_context()->>''kind''=''system'' AND public.request_context()->>''scope''=''waitlist'') WITH CHECK(public.request_context()->>''kind''=''system'' AND public.request_context()->>''scope''=''waitlist'')',t);
  EXECUTE format('CREATE POLICY admin_read ON %I FOR SELECT TO findfix_app USING(public.platform_role() IN (''admin'',''support'') AND public.has_platform_scope(''WAITLIST_ADMIN''))',t);
 END LOOP;
END $$;
CREATE POLICY admin_update ON waitlist_entries FOR UPDATE TO findfix_app USING(public.platform_role()='admin' AND public.has_platform_scope('WAITLIST_ADMIN')) WITH CHECK(public.platform_role()='admin' AND public.has_platform_scope('WAITLIST_ADMIN'));
CREATE POLICY admin_insert_consent ON waitlist_consents FOR INSERT TO findfix_app WITH CHECK(public.platform_role()='admin' AND public.has_platform_scope('WAITLIST_ADMIN'));
CREATE POLICY admin_insert_event ON waitlist_events FOR INSERT TO findfix_app WITH CHECK(public.platform_role() IN ('admin','support') AND public.has_platform_scope('WAITLIST_ADMIN'));
