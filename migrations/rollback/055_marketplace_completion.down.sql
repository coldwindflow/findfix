DROP POLICY IF EXISTS marketplace_notify ON notifications;
REVOKE INSERT ON notifications FROM findfix_authz;
DROP FUNCTION IF EXISTS public.marketplace_notify_targeted(uuid);
DROP FUNCTION IF EXISTS public.marketplace_my_tenant(text);
DROP FUNCTION IF EXISTS public.marketplace_my_providers();
DROP FUNCTION IF EXISTS public.marketplace_public_reviews(text,integer);
DELETE FROM platform_settings WHERE key='review_text_public_active';
ALTER TABLE reviews DROP COLUMN IF EXISTS text_public, DROP COLUMN IF EXISTS display_alias;
DROP FUNCTION IF EXISTS public.marketplace_request_target(text,uuid);
DROP FUNCTION IF EXISTS public.marketplace_compare(text,text);
DROP FUNCTION IF EXISTS public.marketplace_comparison_groups(text);
CREATE OR REPLACE FUNCTION public.marketplace_public_services(p_slug text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',m.public_id,'name',s.name,'headline',m.headline,'mode',m.mode,'category',c.name,'price_satang',s.price_satang,'first_min',s.first_min,'additional_min',s.additional_min,
   'instant_available',(m.mode IN ('INSTANT_BOOKING','BOTH') AND public.marketplace_tenant_open(m.tenant_id))) ORDER BY s.name),'[]'::jsonb)
 FROM public.marketplace_services m
 JOIN public.provider_profiles p ON p.owner_tenant_id=m.tenant_id AND p.id=public.public_provider_id(p_slug)
 JOIN public.services s ON s.tenant_id=m.tenant_id AND s.id=m.service_id AND s.active
 JOIN public.service_categories c ON c.id=m.category_id
 WHERE m.published
$$;
DROP FUNCTION public.network_open_requests();
CREATE FUNCTION public.network_open_requests() RETURNS TABLE(provider_id uuid, request_id uuid, category_id uuid, category_name text, title text, description text, region_code text, preferred_date date, preferred_window text, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT p.provider_id,r.id,r.category_id,c.name,r.title,r.description,r.region_code,r.preferred_date,r.preferred_window,r.expires_at
 FROM unnest(public.net_providers(false)) AS p(provider_id)
 JOIN public.service_requests r ON r.status='OPEN' AND r.channel='MARKETPLACE' AND r.expires_at>now()
 JOIN public.service_categories c ON c.id=r.category_id AND c.active
 WHERE public.network_active() AND public.provider_eligible(p.provider_id)
   AND EXISTS(SELECT 1 FROM public.provider_capabilities pc WHERE pc.provider_id=p.provider_id AND pc.category_id=r.category_id)
   AND EXISTS(SELECT 1 FROM public.provider_territories pt WHERE pt.provider_id=p.provider_id AND pt.region_code=r.region_code)
$$;
ALTER FUNCTION public.network_open_requests() OWNER TO findfix_authz; REVOKE ALL ON FUNCTION public.network_open_requests() FROM PUBLIC; GRANT EXECUTE ON FUNCTION public.network_open_requests() TO findfix_app;
DROP TRIGGER IF EXISTS quotations_targeted_guard ON provider_quotations;
DROP FUNCTION IF EXISTS quotations_targeted_guard();
DROP TRIGGER IF EXISTS requests_targeting_guard ON service_requests;
DROP FUNCTION IF EXISTS requests_targeting_guard();
ALTER TABLE service_requests DROP CONSTRAINT IF EXISTS service_requests_target;
DROP INDEX IF EXISTS service_requests_target;
ALTER TABLE service_requests DROP COLUMN IF EXISTS requirements, DROP COLUMN IF EXISTS target_provider_id, DROP COLUMN IF EXISTS request_mode;
DROP POLICY IF EXISTS marketplace_helper ON warranty_policies;
REVOKE SELECT ON warranty_policies FROM findfix_authz;
DROP TABLE IF EXISTS marketplace_service_attributes;
ALTER TABLE marketplace_services DROP CONSTRAINT IF EXISTS marketplace_price_kind_mode;
ALTER TABLE marketplace_services DROP COLUMN IF EXISTS comparison_group, DROP COLUMN IF EXISTS price_kind;
DROP TABLE IF EXISTS service_comparison_groups;
DELETE FROM schema_migrations WHERE name='055_marketplace_completion.sql';
