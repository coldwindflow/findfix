-- M03 Phases C and D: tenant branding with a tenant-scoped asset store, and the public storefront.
-- Public pages read a fixed projection through a SECURITY DEFINER function owned by findfix_authz: no table of a tenant is reachable
-- from an unauthenticated request. Logos are raster images only (PNG/JPEG/WebP), validated by content, never SVG.

CREATE TABLE tenant_assets (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), kind text NOT NULL CHECK(kind IN ('LOGO')),
 mime text NOT NULL CHECK(mime IN ('image/png','image/jpeg','image/webp')), size_bytes integer NOT NULL CHECK(size_bytes BETWEEN 1 AND 524288),
 width integer NOT NULL CHECK(width BETWEEN 16 AND 4096), height integer NOT NULL CHECK(height BETWEEN 16 AND 4096), sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
 data bytea NOT NULL, created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), CHECK(octet_length(data)=size_bytes)
);
CREATE TABLE tenant_branding (
 tenant_id uuid PRIMARY KEY REFERENCES tenants(id),
 display_name text NOT NULL DEFAULT '' CHECK(length(display_name)<=120), accent_color text CHECK(accent_color IS NULL OR accent_color ~ '^#[0-9A-Fa-f]{6}$'),
 contact_phone text NOT NULL DEFAULT '' CHECK(length(contact_phone)<=50), contact_email text NOT NULL DEFAULT '' CHECK(length(contact_email)<=200),
 address text NOT NULL DEFAULT '' CHECK(length(address)<=500), tagline text NOT NULL DEFAULT '' CHECK(length(tagline)<=200),
 logo_asset_id uuid, version integer NOT NULL DEFAULT 1, updated_by uuid, updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,logo_asset_id) REFERENCES tenant_assets(tenant_id,id)
);
CREATE TABLE storefront_settings (
 tenant_id uuid PRIMARY KEY REFERENCES tenants(id), enabled boolean NOT NULL DEFAULT false, signup_enabled boolean NOT NULL DEFAULT true,
 headline text NOT NULL DEFAULT '' CHECK(length(headline)<=150), description text NOT NULL DEFAULT '' CHECK(length(description)<=2000), show_prices boolean NOT NULL DEFAULT true,
 meta_title text NOT NULL DEFAULT '' CHECK(length(meta_title)<=70), meta_description text NOT NULL DEFAULT '' CHECK(length(meta_description)<=170),
 version integer NOT NULL DEFAULT 1, updated_by uuid, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE storefront_services (
 tenant_id uuid NOT NULL, service_id uuid NOT NULL, description text NOT NULL DEFAULT '' CHECK(length(description)<=1000), visible boolean NOT NULL DEFAULT true, sort_order integer NOT NULL DEFAULT 0,
 PRIMARY KEY(tenant_id,service_id), FOREIGN KEY(tenant_id,service_id) REFERENCES services(tenant_id,id)
);
-- Custom-domain architecture only: records a requested hostname and its verification state. Nothing routes by Host and no DNS is touched.
CREATE TABLE tenant_domains (
 domain text PRIMARY KEY CHECK(domain ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$' AND length(domain)<=253),
 tenant_id uuid NOT NULL REFERENCES tenants(id), status text NOT NULL DEFAULT 'PENDING_VERIFICATION' CHECK(status IN ('PENDING_VERIFICATION','VERIFIED','DISABLED')),
 verify_token text NOT NULL, created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX tenant_domains_one ON tenant_domains(tenant_id) WHERE status<>'DISABLED';

DO $$ DECLARE t text;
 adm text:='public.context_role() IN (''owner'',''admin'')';
BEGIN
 FOREACH t IN ARRAY ARRAY['tenant_assets','tenant_branding','storefront_settings','storefront_services','tenant_domains'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY read_scope ON %I FOR SELECT USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>''kind''=''user'')',t);
  EXECUTE format('CREATE POLICY manage_scope ON %I FOR ALL USING(tenant_id=public.authenticated_tenant() AND %s) WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',t,adm,adm);
 END LOOP;
 -- The platform (definer functions run as findfix_authz) may read what a public page shows, and nothing else.
 FOREACH t IN ARRAY ARRAY['tenant_assets','tenant_branding','storefront_settings','storefront_services','services','scheduling_policies','service_regions'] LOOP
  EXECUTE format('CREATE POLICY storefront_helper ON %I FOR SELECT TO findfix_authz USING(true)',t);
 END LOOP;
END $$;
GRANT SELECT ON tenant_assets,tenant_branding,storefront_settings,storefront_services TO findfix_authz;
GRANT SELECT(tenant_id,id,name,price_satang,first_min,additional_min,active) ON services TO findfix_authz;
GRANT SELECT(tenant_id,policy) ON scheduling_policies TO findfix_authz;
GRANT SELECT(tenant_id,code,active) ON service_regions TO findfix_authz;

-- Public projection for /s/<slug>. Returns NULL unless the storefront is enabled and the tenant is open.
CREATE FUNCTION public.storefront_public(p_slug text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT jsonb_build_object(
  'tenant_id',t.id,'name',t.name,'slug',t.slug,'timezone',t.timezone,
  'branding',jsonb_build_object('display_name',b.display_name,'accent_color',b.accent_color,'contact_phone',b.contact_phone,'contact_email',b.contact_email,'address',b.address,'tagline',b.tagline,'has_logo',b.logo_asset_id IS NOT NULL),
  'settings',jsonb_build_object('headline',s.headline,'description',s.description,'show_prices',s.show_prices,'signup_enabled',s.signup_enabled,'meta_title',s.meta_title,'meta_description',s.meta_description),
  'services',COALESCE((SELECT jsonb_agg(jsonb_build_object('name',v.name,'description',COALESCE(ss.description,''),'duration_min',v.first_min,'price_satang',CASE WHEN s.show_prices THEN v.price_satang END) ORDER BY COALESCE(ss.sort_order,0),v.name)
     FROM public.services v LEFT JOIN public.storefront_services ss ON ss.tenant_id=v.tenant_id AND ss.service_id=v.id WHERE v.tenant_id=t.id AND v.active AND COALESCE(ss.visible,true)),'[]'::jsonb),
  'hours',(SELECT p.policy->'layers'->'tenant' FROM public.scheduling_policies p WHERE p.tenant_id=t.id),
  'regions',COALESCE((SELECT jsonb_agg(r.code ORDER BY r.code) FROM public.service_regions r WHERE r.tenant_id=t.id AND r.active),'[]'::jsonb),
  'booking_enabled',t.scheduled_enabled,
  'subscription',(SELECT jsonb_build_object('status',sb.status,'period_end',sb.period_end,'cancel_at_period_end',sb.cancel_at_period_end,'grace_days',sb.grace_days,'plan_grace_days',p.grace_days,'features',p.features) FROM public.subscriptions sb JOIN public.plans p ON p.id=sb.plan_id WHERE sb.tenant_id=t.id),
  'default_grace_days',(SELECT value FROM public.platform_settings WHERE key='default_grace_days'),
  'require_subscription',(SELECT value FROM public.platform_settings WHERE key='require_subscription'))
 FROM public.tenants t JOIN public.storefront_settings s ON s.tenant_id=t.id AND s.enabled LEFT JOIN public.tenant_branding b ON b.tenant_id=t.id
 WHERE t.slug=p_slug AND t.status IN ('trial','active')
$$;
CREATE FUNCTION public.storefront_logo(p_slug text) RETURNS TABLE(mime text,data bytea,sha256 text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT a.mime,a.data,a.sha256 FROM public.tenants t JOIN public.storefront_settings s ON s.tenant_id=t.id AND s.enabled JOIN public.tenant_branding b ON b.tenant_id=t.id
 JOIN public.tenant_assets a ON a.tenant_id=t.id AND a.id=b.logo_asset_id WHERE t.slug=p_slug AND t.status IN ('trial','active')
$$;
-- Self-registration of a customer into one storefront tenant (never staff roles); the application verifies the password of existing accounts.
CREATE FUNCTION public.storefront_signup_target(p_slug text) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT t.id FROM public.tenants t JOIN public.storefront_settings s ON s.tenant_id=t.id AND s.enabled AND s.signup_enabled WHERE t.slug=p_slug AND t.status IN ('trial','active')
$$;
ALTER FUNCTION public.storefront_public(text) OWNER TO findfix_authz;
ALTER FUNCTION public.storefront_logo(text) OWNER TO findfix_authz;
ALTER FUNCTION public.storefront_signup_target(text) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.storefront_public(text),public.storefront_logo(text),public.storefront_signup_target(text) FROM PUBLIC;

-- Customer self-registration through an enabled storefront: a dedicated auth scope that can only create/read the caller's own user
-- row (matched by the signed email) and insert a CUSTOMER membership for a tenant whose storefront allows sign-up.
CREATE FUNCTION public.storefront_open(p_tenant uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.tenants t JOIN public.storefront_settings s ON s.tenant_id=t.id AND s.enabled AND s.signup_enabled WHERE t.id=p_tenant AND t.status IN ('trial','active'))
$$;
ALTER FUNCTION public.storefront_open(uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.storefront_open(uuid) FROM PUBLIC;
CREATE POLICY users_storefront_read ON users FOR SELECT TO findfix_app USING(public.request_context()->>'kind'='auth' AND public.request_context()->>'scope'='storefront-signup' AND email=public.request_context()->>'email');
CREATE POLICY users_storefront_insert ON users FOR INSERT TO findfix_app WITH CHECK(public.request_context()->>'kind'='auth' AND public.request_context()->>'scope'='storefront-signup' AND email=public.request_context()->>'email');
CREATE POLICY memberships_storefront_insert ON memberships FOR INSERT TO findfix_app WITH CHECK(public.request_context()->>'kind'='auth' AND public.request_context()->>'scope'='storefront-member'
  AND tenant_id=(public.request_context()->>'tenant')::uuid AND user_id=(public.request_context()->>'user')::uuid AND role='customer' AND role=public.request_context()->>'role' AND public.storefront_open(tenant_id));
