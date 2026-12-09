-- Rolls back 066 (Marketplace listings, storefront profile). NOT a recovery path for a database in use: recovery is a restore of the
-- pre-deployment backup, or simply running the previous release on this schema (066 is additive; the previous code ignores it).
-- Refuses while data created under 066 exists (posts, cover images, usernames, themes, white-label choice, service tags), unless the operator
-- sets findfix.rollback_confirm_data_loss='yes' in the same session.
DO $$ BEGIN
 IF (EXISTS(SELECT 1 FROM storefront_posts) OR EXISTS(SELECT 1 FROM tenant_assets WHERE kind='COVER')
     OR EXISTS(SELECT 1 FROM storefront_settings WHERE username IS NOT NULL OR theme<>'white' OR hide_platform_brand)
     OR EXISTS(SELECT 1 FROM marketplace_services WHERE cardinality(tags)>0))
    AND current_setting('findfix.rollback_confirm_data_loss', true) IS DISTINCT FROM 'yes' THEN
  RAISE EXCEPTION 'ROLLBACK_WOULD_DELETE_DATA: restore the pre-deployment backup instead';
 END IF;
END $$;
DROP FUNCTION IF EXISTS public.marketplace_listings(text,text[],text,text,integer,integer);
DROP FUNCTION IF EXISTS public.storefront_cover(text);
-- storefront_public / storefront_logo: the 029 definitions
CREATE OR REPLACE FUNCTION public.storefront_public(p_slug text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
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
CREATE OR REPLACE FUNCTION public.storefront_logo(p_slug text) RETURNS TABLE(mime text,data bytea,sha256 text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT a.mime,a.data,a.sha256 FROM public.tenants t JOIN public.storefront_settings s ON s.tenant_id=t.id AND s.enabled JOIN public.tenant_branding b ON b.tenant_id=t.id
 JOIN public.tenant_assets a ON a.tenant_id=t.id AND a.id=b.logo_asset_id WHERE t.slug=p_slug AND t.status IN ('trial','active')
$$;
DROP FUNCTION IF EXISTS public.storefront_marketplace(uuid);
DROP FUNCTION IF EXISTS public.storefront_username_taken(text,uuid);
DROP TRIGGER IF EXISTS tenant_branding_asset_kinds ON tenant_branding;
DROP FUNCTION IF EXISTS public.tenant_branding_asset_kinds();
DROP TABLE IF EXISTS storefront_posts;
ALTER TABLE tenant_branding DROP CONSTRAINT IF EXISTS tenant_branding_cover_fk, DROP COLUMN IF EXISTS cover_asset_id;
-- cover images (the table forces row security even for its owner: lifted only for this cleanup, then restored)
ALTER TABLE tenant_assets NO FORCE ROW LEVEL SECURITY;
DELETE FROM tenant_assets WHERE kind='COVER';
ALTER TABLE tenant_assets FORCE ROW LEVEL SECURITY;
-- tenant_assets checks and policies: the 065 definitions
ALTER TABLE tenant_assets DROP CONSTRAINT IF EXISTS tenant_assets_kind_check;
ALTER TABLE tenant_assets ADD CONSTRAINT tenant_assets_kind_check CHECK(kind IN ('LOGO','SIGNATURE','SEAL'));
ALTER TABLE tenant_assets DROP CONSTRAINT IF EXISTS tenant_assets_private_raster;
ALTER TABLE tenant_assets ADD CONSTRAINT tenant_assets_private_raster CHECK(kind='LOGO' OR mime IN ('image/png','image/jpeg'));
DROP POLICY IF EXISTS private_kinds_read ON tenant_assets;
CREATE POLICY private_kinds_read ON tenant_assets AS RESTRICTIVE FOR SELECT TO findfix_app USING(
  kind='LOGO' OR public.context_role()='owner'
  OR EXISTS(SELECT 1 FROM documents d WHERE d.tenant_id=tenant_assets.tenant_id
            AND (d.seller->>'signature_asset_id'=tenant_assets.id::text OR d.seller->>'seal_asset_id'=tenant_assets.id::text)));
DROP POLICY IF EXISTS private_kinds_insert ON tenant_assets;
CREATE POLICY private_kinds_insert ON tenant_assets AS RESTRICTIVE FOR INSERT TO findfix_app WITH CHECK(kind='LOGO' OR public.context_role()='owner');
DROP POLICY IF EXISTS private_kinds_update ON tenant_assets;
CREATE POLICY private_kinds_update ON tenant_assets AS RESTRICTIVE FOR UPDATE TO findfix_app
  USING(kind='LOGO' OR public.context_role()='owner') WITH CHECK(kind='LOGO' OR public.context_role()='owner');
DROP POLICY IF EXISTS issued_assets_kept ON tenant_assets;
CREATE POLICY issued_assets_kept ON tenant_assets AS RESTRICTIVE FOR DELETE TO findfix_app USING(
  kind='LOGO' AND NOT public.asset_on_issued_document(tenant_assets.tenant_id, tenant_assets.id));
DROP INDEX IF EXISTS storefront_settings_username;
ALTER TABLE storefront_settings DROP COLUMN IF EXISTS username, DROP COLUMN IF EXISTS theme, DROP COLUMN IF EXISTS hide_platform_brand;
ALTER TABLE marketplace_services DROP COLUMN IF EXISTS tags;
DELETE FROM schema_migrations WHERE name='066_marketplace_storefront.sql';
