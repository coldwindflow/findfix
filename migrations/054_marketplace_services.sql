-- FINDFIX-MP-002: tenant-configurable Marketplace service publication, a dedicated membership scope for Marketplace instant bookings, and consumer favourites.
-- Backward compatible: every new table starts empty, nothing is published by default, no existing row or policy changes meaning.
-- The Marketplace stays gated by the existing switches (platform network_active, provider eligibility, per-tenant MARKETPLACE channel).
CREATE TABLE marketplace_services (
 tenant_id uuid NOT NULL, service_id uuid NOT NULL, public_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
 category_id uuid NOT NULL REFERENCES service_categories(id),
 mode text NOT NULL DEFAULT 'REQUEST_QUOTATION' CHECK(mode IN ('INSTANT_BOOKING','REQUEST_QUOTATION','BOTH')),
 published boolean NOT NULL DEFAULT false, headline text NOT NULL DEFAULT '' CHECK(length(headline)<=160),
 published_at timestamptz, updated_by uuid, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,service_id), FOREIGN KEY(tenant_id,service_id) REFERENCES services(tenant_id,id)
);
DO $$ DECLARE adm text:='public.context_role() IN (''owner'',''admin'')';
BEGIN
 ALTER TABLE marketplace_services ENABLE ROW LEVEL SECURITY; ALTER TABLE marketplace_services FORCE ROW LEVEL SECURITY;
 CREATE POLICY read_scope ON marketplace_services FOR SELECT USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='user');
 EXECUTE format('CREATE POLICY manage_scope ON marketplace_services FOR ALL USING(tenant_id=public.authenticated_tenant() AND %s) WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',adm,adm);
END $$;
CREATE POLICY marketplace_helper ON marketplace_services FOR SELECT TO findfix_authz USING(true);
GRANT SELECT ON marketplace_services TO findfix_authz;
CREATE POLICY marketplace_helper ON tenant_channels FOR SELECT TO findfix_authz USING(true);
GRANT SELECT ON tenant_channels TO findfix_authz;

-- A tenant can take Marketplace bookings only while ALL of these hold: network switch on, tenant active, its provider profile eligible (manual verification), its Marketplace channel on.
CREATE FUNCTION public.marketplace_tenant_open(p_tenant uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT public.network_active()
   AND EXISTS(SELECT 1 FROM public.tenants t WHERE t.id=p_tenant AND t.status IN ('trial','active'))
   AND EXISTS(SELECT 1 FROM public.provider_profiles p WHERE p.owner_tenant_id=p_tenant AND public.provider_eligible(p.id))
   AND EXISTS(SELECT 1 FROM public.tenant_channels c WHERE c.tenant_id=p_tenant AND c.channel='MARKETPLACE' AND c.active)
$$;
-- Public projection: only explicitly published services of a provider that is visible in the public directory. Opaque public ids, no tenant ids.
CREATE FUNCTION public.marketplace_public_services(p_slug text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',m.public_id,'name',s.name,'headline',m.headline,'mode',m.mode,'category',c.name,'price_satang',s.price_satang,'first_min',s.first_min,'additional_min',s.additional_min,
   'instant_available',(m.mode IN ('INSTANT_BOOKING','BOTH') AND public.marketplace_tenant_open(m.tenant_id))) ORDER BY s.name),'[]'::jsonb)
 FROM public.marketplace_services m
 JOIN public.provider_profiles p ON p.owner_tenant_id=m.tenant_id AND p.id=public.public_provider_id(p_slug)
 JOIN public.services s ON s.tenant_id=m.tenant_id AND s.id=m.service_id AND s.active
 JOIN public.service_categories c ON c.id=m.category_id
 WHERE m.published
$$;
CREATE FUNCTION public.marketplace_booking_target(p_slug text, p_public uuid) RETURNS TABLE(tenant_id uuid, service_id uuid, category_id uuid, provider_id uuid, region_code text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT m.tenant_id,m.service_id,m.category_id,p.id,(SELECT t.region_code FROM public.provider_territories t WHERE t.provider_id=p.id ORDER BY t.region_code LIMIT 1) FROM public.marketplace_services m
 JOIN public.provider_profiles p ON p.owner_tenant_id=m.tenant_id AND p.id=public.public_provider_id(p_slug)
 JOIN public.services s ON s.tenant_id=m.tenant_id AND s.id=m.service_id AND s.active
 WHERE m.public_id=p_public AND m.published AND m.mode IN ('INSTANT_BOOKING','BOTH') AND public.marketplace_tenant_open(m.tenant_id)
$$;
ALTER FUNCTION public.marketplace_tenant_open(uuid) OWNER TO findfix_authz;
ALTER FUNCTION public.marketplace_public_services(text) OWNER TO findfix_authz;
ALTER FUNCTION public.marketplace_booking_target(text,uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.marketplace_tenant_open(uuid),public.marketplace_public_services(text),public.marketplace_booking_target(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.marketplace_tenant_open(uuid),public.marketplace_public_services(text),public.marketplace_booking_target(text,uuid) TO findfix_app;

-- Instant Marketplace booking creates a scoped CUSTOMER membership in the provider tenant for the booking consumer (never a staff role), only while the tenant is open for Marketplace bookings.
CREATE POLICY memberships_marketplace_insert ON memberships FOR INSERT TO findfix_app WITH CHECK(public.request_context()->>'kind'='auth' AND public.request_context()->>'scope'='marketplace-member'
  AND tenant_id=(public.request_context()->>'tenant')::uuid AND user_id=(public.request_context()->>'user')::uuid AND role='customer' AND role=public.request_context()->>'role' AND public.marketplace_tenant_open(tenant_id));

-- Customer favourites (network identity): private to the consumer; a provider never sees who favourited it.
CREATE TABLE consumer_favorites (user_id uuid NOT NULL REFERENCES users(id), provider_id uuid NOT NULL REFERENCES provider_profiles(id), created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,provider_id));
ALTER TABLE consumer_favorites ENABLE ROW LEVEL SECURITY; ALTER TABLE consumer_favorites FORCE ROW LEVEL SECURITY;
CREATE POLICY own ON consumer_favorites FOR ALL TO findfix_app USING(user_id=public.net_actor()) WITH CHECK(user_id=public.net_actor());
CREATE POLICY marketplace_helper ON consumer_favorites FOR SELECT TO findfix_authz USING(true);
GRANT SELECT ON consumer_favorites TO findfix_authz;
CREATE FUNCTION public.marketplace_favorites() RETURNS SETOF jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT public.public_profile_card(f.provider_id) FROM public.consumer_favorites f
 JOIN public.public_profiles u ON u.provider_id=f.provider_id AND u.status='PUBLISHED' JOIN public.provider_profiles p ON p.id=f.provider_id AND p.participation='ACTIVE'
 WHERE f.user_id=public.net_actor() AND public.public_directory_open() ORDER BY f.created_at DESC
$$;
ALTER FUNCTION public.marketplace_favorites() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.marketplace_favorites() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.marketplace_favorites() TO findfix_app;

-- A Marketplace instant booking links the new job to its engagement and records its lineage. Only trusted server code (signed network event), only for a CUSTOMER context,
-- only MARKETPLACE provenance in the context tenant: the existing staff-only policies stay unchanged.
CREATE POLICY marketplace_instant_lineage ON job_lineage FOR INSERT TO findfix_app WITH CHECK(public.context_event()='network' AND tenant_id=public.authenticated_tenant() AND public.context_role()='customer'
  AND original_channel='MARKETPLACE' AND receiving_channel='MARKETPLACE' AND hop=0 AND transfer_id IS NULL AND engagement_id IS NOT NULL);
CREATE POLICY marketplace_instant_link ON jobs FOR UPDATE TO findfix_app USING(public.context_event()='network' AND tenant_id=public.authenticated_tenant() AND public.context_role()='customer' AND source='MARKETPLACE' AND engagement_id IS NULL)
  WITH CHECK(public.context_event()='network' AND tenant_id=public.authenticated_tenant() AND public.context_role()='customer' AND source='MARKETPLACE' AND engagement_id IS NOT NULL);
