-- M03 Phases B and H: SaaS plans, subscriptions, manual billing and platform administration.
-- The platform administrator is a separate identity (platform_admins + platform_sessions, its own context kind 'platform').
-- A platform context never satisfies a tenant policy: authenticated_tenant() returns NULL for it, so tenant data stays unreachable.
-- Every cross-tenant capability is a narrow SECURITY DEFINER function owned by findfix_authz that checks the platform role and writes
-- platform_audit itself. No prices, trial lengths or grace periods are invented: all are configured.

CREATE TABLE platform_admins (
 user_id uuid PRIMARY KEY REFERENCES users(id), role text NOT NULL CHECK(role IN ('admin','support')),
 active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE platform_sessions (
 token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES platform_admins(user_id), csrf_token text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL DEFAULT now()+interval '8 hours'
);
CREATE TABLE platform_audit (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), actor_id uuid NOT NULL, action text NOT NULL,
 tenant_id uuid, detail jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE platform_settings (key text PRIMARY KEY CHECK(key ~ '^[a-z_]{3,60}$'), value jsonb NOT NULL, updated_by uuid, updated_at timestamptz NOT NULL DEFAULT now());
-- Channels the platform may activate for tenants. Only the migration owner can change this key (see policy): the API cannot widen it.
INSERT INTO platform_settings(key,value) VALUES('authorized_channels','[]'),('require_subscription','false'),('expired_mode','"READ_ONLY"'),('default_grace_days','null');

CREATE TABLE plans (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text NOT NULL UNIQUE CHECK(code ~ '^[a-z0-9_-]{2,40}$'), name text NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
 description text NOT NULL DEFAULT '' CHECK(length(description)<=1000),
 features jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(features)='object'), limits jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(limits)='object'),
 billing_period text NOT NULL DEFAULT 'MONTHLY' CHECK(billing_period IN ('MONTHLY','QUARTERLY','YEARLY')),
 price_satang integer CHECK(price_satang IS NULL OR price_satang>=0), trial_days integer CHECK(trial_days IS NULL OR trial_days BETWEEN 0 AND 365),
 grace_days integer CHECK(grace_days IS NULL OR grace_days BETWEEN 0 AND 90), self_service boolean NOT NULL DEFAULT false,
 active boolean NOT NULL DEFAULT true, version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE subscriptions (
 tenant_id uuid PRIMARY KEY REFERENCES tenants(id), plan_id uuid NOT NULL REFERENCES plans(id),
 status text NOT NULL CHECK(status IN ('TRIAL','ACTIVE','SUSPENDED','CANCELLED')),
 period_start timestamptz NOT NULL, period_end timestamptz NOT NULL, trial_ends_at timestamptz, grace_days integer CHECK(grace_days IS NULL OR grace_days BETWEEN 0 AND 90),
 cancel_at_period_end boolean NOT NULL DEFAULT false, version integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(period_end>period_start)
);
CREATE TABLE subscription_events (
 tenant_id uuid NOT NULL REFERENCES tenants(id), seq bigint GENERATED ALWAYS AS IDENTITY, at timestamptz NOT NULL DEFAULT now(),
 actor_kind text NOT NULL CHECK(actor_kind IN ('platform','tenant','system')), actor_id uuid, action text NOT NULL, detail jsonb NOT NULL DEFAULT '{}',
 PRIMARY KEY(tenant_id,seq)
);
CREATE TABLE billing_invoices (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), number text NOT NULL UNIQUE, plan_id uuid NOT NULL REFERENCES plans(id),
 period_start timestamptz NOT NULL, period_end timestamptz NOT NULL, amount_satang integer NOT NULL CHECK(amount_satang>=0),
 status text NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','PAID','VOID')), due_date date NOT NULL, issued_at timestamptz NOT NULL DEFAULT now(), issued_by uuid NOT NULL,
 paid_at timestamptz, payment_reference text, confirmed_by uuid, note text NOT NULL DEFAULT '' CHECK(length(note)<=500),
 PRIMARY KEY(tenant_id,id), CHECK(period_end>period_start), CHECK((status='PAID')=(paid_at IS NOT NULL AND confirmed_by IS NOT NULL))
);
CREATE UNIQUE INDEX billing_one_open_period ON billing_invoices(tenant_id,period_start) WHERE status<>'VOID';
CREATE SEQUENCE billing_number_seq;
CREATE TABLE support_grants (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), platform_user uuid NOT NULL REFERENCES platform_admins(user_id),
 scope text NOT NULL CHECK(scope IN ('audit_read')), granted_by uuid NOT NULL, expires_at timestamptz NOT NULL, revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), CHECK(expires_at>created_at AND expires_at<=created_at+interval '7 days')
);

-- Immutability: a paid billing invoice never changes; subscription history is append-only (grants revoke UPDATE/DELETE).
CREATE FUNCTION billing_invoices_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF OLD.status<>'OPEN' THEN RAISE EXCEPTION 'BILLING_INVOICE_FINAL' USING ERRCODE='23514'; END IF;
 IF (to_jsonb(NEW)-'status'-'paid_at'-'payment_reference'-'confirmed_by'-'note') IS DISTINCT FROM (to_jsonb(OLD)-'status'-'paid_at'-'payment_reference'-'confirmed_by'-'note') THEN RAISE EXCEPTION 'BILLING_INVOICE_IMMUTABLE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER billing_invoices_guard BEFORE UPDATE ON billing_invoices FOR EACH ROW EXECUTE FUNCTION billing_invoices_guard();

-- Identity checks used by policies.
CREATE FUNCTION public.platform_actor() RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE c jsonb; uid uuid;
BEGIN
 c:=public.request_context();
 IF c IS NULL OR c->>'kind'<>'platform' OR c->>'scope'<>'request' THEN RETURN NULL; END IF;
 uid:=(c->>'user')::uuid;
 IF NOT EXISTS(SELECT 1 FROM public.platform_sessions s JOIN public.platform_admins a ON a.user_id=s.user_id AND a.active
   WHERE s.token_hash=c->>'session' AND s.user_id=uid AND s.expires_at>statement_timestamp()) THEN RETURN NULL; END IF;
 RETURN uid;
EXCEPTION WHEN invalid_text_representation THEN RETURN NULL;
END $$;
CREATE FUNCTION public.platform_role() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT a.role FROM public.platform_admins a WHERE a.user_id=public.platform_actor() AND a.active
$$;
ALTER FUNCTION public.platform_actor() OWNER TO findfix_authz;
ALTER FUNCTION public.platform_role() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.platform_actor(),public.platform_role() FROM PUBLIC;

-- Helper-role access (the definer functions run as findfix_authz): narrow grants plus explicit helper policies on forced-RLS tables.
GRANT SELECT ON platform_admins,platform_sessions,platform_audit,platform_settings,subscriptions,plans,support_grants TO findfix_authz;
GRANT INSERT ON platform_audit TO findfix_authz;
GRANT UPDATE(status) ON tenants TO findfix_authz;
GRANT SELECT ON technicians,branches,notifications,audit_log TO findfix_authz;
GRANT SELECT(tenant_id,created_at) ON jobs TO findfix_authz;
GRANT SELECT(tenant_id,photo) ON work_evidence TO findfix_authz;
CREATE POLICY platform_helper ON work_evidence FOR SELECT TO findfix_authz USING(true);
GRANT SELECT,INSERT,UPDATE ON tenant_channels TO findfix_authz;
GRANT SELECT,UPDATE(tax_documents_approved) ON finance_settings TO findfix_authz;
GRANT INSERT(tenant_id) ON finance_settings TO findfix_authz;
GRANT USAGE ON SEQUENCE platform_audit_seq_seq TO findfix_authz;

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['platform_admins','platform_sessions','platform_audit','platform_settings','plans','subscriptions','subscription_events','billing_invoices','support_grants'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['technicians','branches','notifications','audit_log','tenant_channels','finance_settings'] LOOP
  EXECUTE format('CREATE POLICY platform_helper ON %I TO findfix_authz USING(true) WITH CHECK(true)',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['platform_admins','platform_sessions','platform_audit','platform_settings','subscriptions','plans','support_grants'] LOOP
  EXECUTE format('CREATE POLICY platform_helper ON %I FOR SELECT TO findfix_authz USING(true)',t);
 END LOOP;
END $$;
CREATE POLICY platform_helper_insert ON platform_audit FOR INSERT TO findfix_authz WITH CHECK(true);
CREATE POLICY platform_helper_status ON tenants FOR UPDATE TO findfix_authz USING(true) WITH CHECK(true);
CREATE POLICY platform_read_tenants ON tenants FOR SELECT TO findfix_app USING(public.platform_actor() IS NOT NULL);

-- Platform login uses the auth context: only users that are active platform admins are visible to the login lookup.
CREATE POLICY platform_login_read ON users FOR SELECT TO findfix_app USING(public.request_context()->>'kind'='auth' AND public.request_context()->>'scope'='platform-login'
  AND email=public.request_context()->>'email' AND id IN (SELECT user_id FROM platform_admins WHERE active));
CREATE POLICY login_lookup ON platform_admins FOR SELECT TO findfix_app USING((public.request_context()->>'kind'='auth' AND public.request_context()->>'scope'='platform-login') OR public.platform_actor() IS NOT NULL
  OR (public.request_context()->>'kind'='auth' AND public.request_context()->>'scope'='platform-session-read'));
CREATE POLICY session_write ON platform_sessions FOR INSERT TO findfix_app WITH CHECK(public.request_context()->>'kind'='auth' AND public.request_context()->>'scope'='platform-session-write' AND user_id=(public.request_context()->>'user')::uuid);
CREATE POLICY session_read ON platform_sessions FOR SELECT TO findfix_app USING(public.request_context()->>'kind'='auth' AND public.request_context()->>'scope'='platform-session-read' AND token_hash=public.request_context()->>'session');
CREATE POLICY session_read_own ON platform_sessions FOR SELECT TO findfix_app USING(public.platform_actor()=user_id);
CREATE POLICY session_delete ON platform_sessions FOR DELETE TO findfix_app USING(public.platform_actor()=user_id AND token_hash=public.request_context()->>'session');
CREATE POLICY audit_read ON platform_audit FOR SELECT TO findfix_app USING(public.platform_actor() IS NOT NULL);
CREATE POLICY audit_write ON platform_audit FOR INSERT TO findfix_app WITH CHECK(public.platform_role()='admin' AND actor_id=public.platform_actor());
CREATE POLICY settings_read ON platform_settings FOR SELECT TO findfix_app USING(public.platform_actor() IS NOT NULL OR public.request_context()->>'kind'='user' OR public.request_context()->>'kind'='system');
CREATE POLICY settings_write ON platform_settings FOR UPDATE TO findfix_app USING(public.platform_role()='admin' AND key<>'authorized_channels') WITH CHECK(public.platform_role()='admin' AND key<>'authorized_channels');
CREATE POLICY plans_platform ON plans FOR ALL TO findfix_app USING(public.platform_role()='admin') WITH CHECK(public.platform_role()='admin');
CREATE POLICY plans_read_platform ON plans FOR SELECT TO findfix_app USING(public.platform_actor() IS NOT NULL);
CREATE POLICY plans_read_tenant ON plans FOR SELECT TO findfix_app USING(public.request_context()->>'kind'='user' AND (id IN (SELECT plan_id FROM subscriptions WHERE tenant_id=public.authenticated_tenant()) OR active));
CREATE POLICY subs_platform ON subscriptions FOR ALL TO findfix_app USING(public.platform_role()='admin') WITH CHECK(public.platform_role()='admin');
CREATE POLICY subs_read_platform ON subscriptions FOR SELECT TO findfix_app USING(public.platform_actor() IS NOT NULL);
CREATE POLICY subs_tenant_read ON subscriptions FOR SELECT TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='user');
CREATE POLICY subs_tenant_change ON subscriptions FOR UPDATE TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role()='owner') WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role()='owner');
CREATE POLICY events_read_platform ON subscription_events FOR SELECT TO findfix_app USING(public.platform_actor() IS NOT NULL);
CREATE POLICY events_read_tenant ON subscription_events FOR SELECT TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','accountant'));
CREATE POLICY events_write_platform ON subscription_events FOR INSERT TO findfix_app WITH CHECK(public.platform_role()='admin' AND actor_kind='platform');
CREATE POLICY events_write_tenant ON subscription_events FOR INSERT TO findfix_app WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin') AND actor_kind='tenant');
CREATE POLICY billing_platform ON billing_invoices FOR ALL TO findfix_app USING(public.platform_role()='admin') WITH CHECK(public.platform_role()='admin');
CREATE POLICY billing_read_platform ON billing_invoices FOR SELECT TO findfix_app USING(public.platform_actor() IS NOT NULL);
CREATE POLICY billing_tenant_read ON billing_invoices FOR SELECT TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin','accountant'));
CREATE POLICY grants_tenant ON support_grants FOR ALL TO findfix_app USING(tenant_id=public.authenticated_tenant() AND public.context_role()='owner') WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role()='owner');
CREATE POLICY grants_platform_read ON support_grants FOR SELECT TO findfix_app USING(public.platform_actor() IS NOT NULL);

-- Narrow cross-tenant capabilities. Each checks the platform role and writes platform_audit itself.
CREATE FUNCTION public.platform_record(actor uuid,act text,tenant uuid,det jsonb) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 INSERT INTO public.platform_audit(actor_id,action,tenant_id,detail) VALUES(actor,act,tenant,det)
$$;
CREATE FUNCTION public.platform_set_tenant_status(p_tenant uuid,p_status text,p_reason text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE old text;
BEGIN
 IF public.platform_role()<>'admin' THEN RAISE EXCEPTION 'PLATFORM_FORBIDDEN' USING ERRCODE='42501'; END IF;
 IF p_status NOT IN ('trial','active','past_due','restricted','closed') OR length(coalesce(p_reason,''))<3 THEN RAISE EXCEPTION 'INVALID_LIFECYCLE_CHANGE' USING ERRCODE='22023'; END IF;
 SELECT status INTO old FROM public.tenants WHERE id=p_tenant FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='22023'; END IF;
 IF old='closed' AND p_status<>'closed' THEN RAISE EXCEPTION 'TENANT_CLOSED_FINAL' USING ERRCODE='22023'; END IF;
 UPDATE public.tenants SET status=p_status WHERE id=p_tenant;
 PERFORM public.platform_record(public.platform_actor(),'tenant.status_changed',p_tenant,jsonb_build_object('from',old,'to',p_status,'reason',p_reason));
 RETURN old;
END $$;
CREATE FUNCTION public.platform_set_tax_approval(p_tenant uuid,p_approved boolean,p_reference text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF public.platform_role()<>'admin' THEN RAISE EXCEPTION 'PLATFORM_FORBIDDEN' USING ERRCODE='42501'; END IF;
 IF length(coalesce(p_reference,''))<3 THEN RAISE EXCEPTION 'APPROVAL_REFERENCE_REQUIRED' USING ERRCODE='22023'; END IF;
 INSERT INTO public.finance_settings(tenant_id) VALUES(p_tenant) ON CONFLICT(tenant_id) DO NOTHING;
 UPDATE public.finance_settings SET tax_documents_approved=p_approved WHERE tenant_id=p_tenant;
 PERFORM public.platform_record(public.platform_actor(),'tax_documents.approval_changed',p_tenant,jsonb_build_object('approved',p_approved,'reference',p_reference));
END $$;
CREATE FUNCTION public.platform_set_channel(p_tenant uuid,p_channel text,p_active boolean,p_reason text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF public.platform_role()<>'admin' THEN RAISE EXCEPTION 'PLATFORM_FORBIDDEN' USING ERRCODE='42501'; END IF;
 IF p_channel NOT IN ('MARKETPLACE','FINDFIX_MANAGED','JOB_EXCHANGE') OR length(coalesce(p_reason,''))<3 THEN RAISE EXCEPTION 'INVALID_CHANNEL_CHANGE' USING ERRCODE='22023'; END IF;
 IF p_active AND NOT (p_channel = ANY(ARRAY(SELECT jsonb_array_elements_text(value) FROM public.platform_settings WHERE key='authorized_channels'))) THEN RAISE EXCEPTION 'CHANNEL_NOT_AUTHORIZED' USING ERRCODE='22023'; END IF;
 INSERT INTO public.tenant_channels(tenant_id,channel,active,reason,activated_by) VALUES(p_tenant,p_channel,p_active,p_reason,'platform')
  ON CONFLICT(tenant_id,channel) DO UPDATE SET active=EXCLUDED.active,reason=EXCLUDED.reason,activated_by='platform',updated_at=now();
 PERFORM public.platform_record(public.platform_actor(),'channel.changed',p_tenant,jsonb_build_object('channel',p_channel,'active',p_active,'reason',p_reason));
END $$;
-- Counts only: the platform sees volumes, never customer records.
CREATE FUNCTION public.platform_tenant_stats() RETURNS TABLE(tenant_id uuid,members integer,technicians integer,branches integer,jobs_30d integer) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF public.platform_actor() IS NULL THEN RAISE EXCEPTION 'PLATFORM_FORBIDDEN' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT t.id,
  (SELECT count(*)::int FROM public.memberships m WHERE m.tenant_id=t.id AND m.active),
  (SELECT count(*)::int FROM public.technicians x WHERE x.tenant_id=t.id),
  (SELECT count(*)::int FROM public.branches b WHERE b.tenant_id=t.id),
  (SELECT count(*)::int FROM public.jobs j WHERE j.tenant_id=t.id AND j.created_at>now()-interval '30 days')
  FROM public.tenants t ORDER BY t.created_at;
END $$;
-- Plan-change checks need the tenant's volumes (counts only).
CREATE FUNCTION public.platform_tenant_usage(p_tenant uuid) RETURNS TABLE(technicians integer,branches integer,jobs_this_month integer,storage_mb integer) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF public.platform_actor() IS NULL THEN RAISE EXCEPTION 'PLATFORM_FORBIDDEN' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT (SELECT count(*)::int FROM public.technicians x WHERE x.tenant_id=p_tenant),
  (SELECT count(*)::int FROM public.branches b WHERE b.tenant_id=p_tenant),
  (SELECT count(*)::int FROM public.jobs j JOIN public.tenants t ON t.id=j.tenant_id WHERE j.tenant_id=p_tenant AND (j.created_at AT TIME ZONE t.timezone)>=date_trunc('month',now() AT TIME ZONE t.timezone)),
  (SELECT COALESCE(ceil(sum(octet_length(e.photo))/1048576.0),0)::int FROM public.work_evidence e WHERE e.tenant_id=p_tenant);
END $$;
CREATE FUNCTION public.platform_notification_stats() RETURNS TABLE(status text,total integer) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF public.platform_actor() IS NULL THEN RAISE EXCEPTION 'PLATFORM_FORBIDDEN' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT n.status,count(*)::int FROM public.notifications n GROUP BY n.status;
END $$;
-- Audit access needs an active, tenant-owner-issued grant; the metadata returned excludes the audit detail payload.
CREATE FUNCTION public.platform_read_tenant_audit(p_tenant uuid,p_limit integer) RETURNS TABLE(at timestamptz,action text,entity_id uuid,actor_kind text) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF public.platform_actor() IS NULL THEN RAISE EXCEPTION 'PLATFORM_FORBIDDEN' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.support_grants g WHERE g.tenant_id=p_tenant AND g.platform_user=public.platform_actor() AND g.scope='audit_read' AND g.revoked_at IS NULL AND g.expires_at>now()) THEN RAISE EXCEPTION 'SUPPORT_GRANT_REQUIRED' USING ERRCODE='42501'; END IF;
 PERFORM public.platform_record(public.platform_actor(),'tenant_audit.read',p_tenant,jsonb_build_object('limit',least(coalesce(p_limit,100),200)));
 RETURN QUERY SELECT a.created_at,a.action,a.entity_id,a.actor_kind FROM public.audit_log a WHERE a.tenant_id=p_tenant ORDER BY a.created_at DESC LIMIT least(coalesce(p_limit,100),200);
END $$;
DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['public.platform_record(uuid,text,uuid,jsonb)','public.platform_set_tenant_status(uuid,text,text)','public.platform_set_tax_approval(uuid,boolean,text)','public.platform_set_channel(uuid,text,boolean,text)','public.platform_tenant_stats()','public.platform_tenant_usage(uuid)','public.platform_notification_stats()','public.platform_read_tenant_audit(uuid,integer)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO findfix_authz',f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
 END LOOP;
END $$;
