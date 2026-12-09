-- FF-V5-02: Marketplace service listings and the storefront as a business profile. Additive only: new columns with defaults, one new table,
-- widened checks/policies for a public COVER image (same rules as the public LOGO), and definer projections. No existing row is changed.

-- Service catalogue: shop-defined search tags on a Marketplace service (multiple, Thai free text, kept short; validated again by the API).
ALTER TABLE marketplace_services ADD COLUMN tags text[] NOT NULL DEFAULT '{}'
  CHECK(cardinality(tags)<=10 AND array_position(tags,NULL) IS NULL);

-- Storefront: a public username (/s/<username>, /@<username>), a free theme, and the paid option to hide the FindFix mark (enforced by the API
-- through the plan's branding feature). The tenant slug keeps working for every existing link.
ALTER TABLE storefront_settings
  ADD COLUMN username text CHECK(username IS NULL OR username ~ '^[a-z0-9][a-z0-9-]{2,28}[a-z0-9]$'),
  ADD COLUMN theme text NOT NULL DEFAULT 'white' CHECK(theme IN ('white','navy','green')),
  ADD COLUMN hide_platform_brand boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX storefront_settings_username ON storefront_settings(username) WHERE username IS NOT NULL;

-- Public cover image: a tenant asset of kind COVER, public like the logo (never a private signature/seal kind).
ALTER TABLE tenant_assets DROP CONSTRAINT tenant_assets_kind_check;
ALTER TABLE tenant_assets ADD CONSTRAINT tenant_assets_kind_check CHECK(kind IN ('LOGO','COVER','SIGNATURE','SEAL'));
ALTER TABLE tenant_assets DROP CONSTRAINT tenant_assets_private_raster;
ALTER TABLE tenant_assets ADD CONSTRAINT tenant_assets_private_raster CHECK(kind IN ('LOGO','COVER') OR mime IN ('image/png','image/jpeg'));
DROP POLICY private_kinds_read ON tenant_assets;
CREATE POLICY private_kinds_read ON tenant_assets AS RESTRICTIVE FOR SELECT TO findfix_app USING(
  kind IN ('LOGO','COVER') OR public.context_role()='owner'
  OR EXISTS(SELECT 1 FROM documents d WHERE d.tenant_id=tenant_assets.tenant_id
            AND (d.seller->>'signature_asset_id'=tenant_assets.id::text OR d.seller->>'seal_asset_id'=tenant_assets.id::text)));
DROP POLICY private_kinds_insert ON tenant_assets;
CREATE POLICY private_kinds_insert ON tenant_assets AS RESTRICTIVE FOR INSERT TO findfix_app WITH CHECK(kind IN ('LOGO','COVER') OR public.context_role()='owner');
DROP POLICY private_kinds_update ON tenant_assets;
CREATE POLICY private_kinds_update ON tenant_assets AS RESTRICTIVE FOR UPDATE TO findfix_app
  USING(kind IN ('LOGO','COVER') OR public.context_role()='owner') WITH CHECK(kind IN ('LOGO','COVER') OR public.context_role()='owner');
DROP POLICY issued_assets_kept ON tenant_assets;
CREATE POLICY issued_assets_kept ON tenant_assets AS RESTRICTIVE FOR DELETE TO findfix_app USING(
  kind='COVER' OR (kind='LOGO' AND NOT public.asset_on_issued_document(tenant_assets.tenant_id, tenant_assets.id)));
ALTER TABLE tenant_branding ADD COLUMN cover_asset_id uuid,
  ADD CONSTRAINT tenant_branding_cover_fk FOREIGN KEY(tenant_id,cover_asset_id) REFERENCES tenant_assets(tenant_id,id);
-- The public logo and cover can only ever reference an asset of that kind: a private SIGNATURE/SEAL version can never become a public image.
-- (Runs as the caller; LOGO/COVER rows are visible to every tenant role, so the check never depends on who saves.)
CREATE FUNCTION public.tenant_branding_asset_kinds() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NEW.logo_asset_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM tenant_assets a WHERE a.tenant_id=NEW.tenant_id AND a.id=NEW.logo_asset_id AND a.kind='LOGO') THEN
  RAISE EXCEPTION 'ASSET_KIND_MISMATCH' USING ERRCODE='23514';
 END IF;
 IF NEW.cover_asset_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM tenant_assets a WHERE a.tenant_id=NEW.tenant_id AND a.id=NEW.cover_asset_id AND a.kind='COVER') THEN
  RAISE EXCEPTION 'ASSET_KIND_MISMATCH' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER tenant_branding_asset_kinds BEFORE INSERT OR UPDATE OF logo_asset_id, cover_asset_id ON tenant_branding
  FOR EACH ROW EXECUTE FUNCTION public.tenant_branding_asset_kinds();

-- Storefront posts: short text updates the shop publishes on its page (owner/admin write; public read only through the projection).
CREATE TABLE storefront_posts (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(),
 body text NOT NULL CHECK(length(btrim(body)) BETWEEN 1 AND 2000), published boolean NOT NULL DEFAULT true,
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id)
);
CREATE INDEX storefront_posts_recent ON storefront_posts(tenant_id,created_at DESC);
ALTER TABLE storefront_posts ENABLE ROW LEVEL SECURITY; ALTER TABLE storefront_posts FORCE ROW LEVEL SECURITY;
-- Drafts are visible to the owner/admin only; other members of the business see published posts only.
CREATE POLICY read_scope ON storefront_posts FOR SELECT USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='user'
  AND (published OR public.context_role() IN ('owner','admin')));
CREATE POLICY manage_scope ON storefront_posts FOR ALL USING(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin'))
  WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin'));
CREATE POLICY storefront_helper ON storefront_posts FOR SELECT TO findfix_authz USING(true);
GRANT SELECT,INSERT,UPDATE,DELETE ON storefront_posts TO findfix_app;
GRANT SELECT ON storefront_posts TO findfix_authz;


-- A username must not be another business's slug (one public address, one business). Answered as a boolean only.
CREATE FUNCTION public.storefront_username_taken(p_name text, p_tenant uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.tenants t WHERE t.slug=p_name AND t.id<>p_tenant)
     OR EXISTS(SELECT 1 FROM public.storefront_settings s WHERE s.username=p_name AND s.tenant_id<>p_tenant)
$$;
ALTER FUNCTION public.storefront_username_taken(text,uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.storefront_username_taken(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.storefront_username_taken(text,uuid) TO findfix_app;
GRANT SELECT(id,slug) ON tenants TO findfix_authz;

-- The business's published Marketplace profile (if any): real followers (consumer favourites), real reviews, approved portfolio.
CREATE FUNCTION public.storefront_marketplace(p_tenant uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT jsonb_build_object('slug',u.slug,
   'followers',(SELECT count(*) FROM public.consumer_favorites f WHERE f.provider_id=p.id),
   'verified',(p.verification='VERIFIED' AND p.verification_method='MANUAL_REVIEW'),
   'reviews',(SELECT CASE WHEN count(*)=0 THEN NULL ELSE jsonb_build_object('count',count(*),'average',round(avg(r.rating)::numeric,2)) END FROM public.reviews r
              WHERE r.status='PUBLISHED' AND r.engagement_id IN (SELECT a.engagement_id FROM public.engagement_awards a WHERE a.provider_id=p.id)),
   'portfolio',COALESCE((SELECT jsonb_agg(jsonb_build_object('title',i.title,'description',i.description,'done_on',i.done_on,
        'images',COALESCE((SELECT jsonb_agg(m.id ORDER BY m.created_at) FROM public.public_portfolio_images m WHERE m.provider_id=i.provider_id AND m.item_id=i.id AND m.status='APPROVED'),'[]'::jsonb))
        ORDER BY i.done_on DESC NULLS LAST,i.created_at DESC) FROM public.public_portfolio_items i WHERE i.provider_id=p.id),'[]'::jsonb))
 FROM public.provider_profiles p JOIN public.public_profiles u ON u.provider_id=p.id
 WHERE p.owner_tenant_id=p_tenant AND u.status='PUBLISHED' AND p.participation='ACTIVE' AND public.public_directory_open()
 ORDER BY u.published_at LIMIT 1
$$;
ALTER FUNCTION public.storefront_marketplace(uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.storefront_marketplace(uuid) FROM PUBLIC;

-- Public projection for /s/<slug or username>, extended (same gates as before: storefront enabled, tenant open).
CREATE OR REPLACE FUNCTION public.storefront_public(p_slug text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT jsonb_build_object(
  'tenant_id',t.id,'name',t.name,'slug',t.slug,'username',s.username,'timezone',t.timezone,
  'branding',jsonb_build_object('display_name',b.display_name,'accent_color',b.accent_color,'contact_phone',b.contact_phone,'contact_email',b.contact_email,'address',b.address,'tagline',b.tagline,
     'has_logo',b.logo_asset_id IS NOT NULL,'has_cover',b.cover_asset_id IS NOT NULL),
  'settings',jsonb_build_object('headline',s.headline,'description',s.description,'show_prices',s.show_prices,'signup_enabled',s.signup_enabled,'meta_title',s.meta_title,'meta_description',s.meta_description,
     'theme',s.theme,'hide_platform_brand',s.hide_platform_brand),
  'services',COALESCE((SELECT jsonb_agg(jsonb_build_object('name',v.name,'description',COALESCE(ss.description,''),'duration_min',v.first_min,'price_satang',CASE WHEN s.show_prices THEN v.price_satang END,
       'category',(SELECT c.name FROM public.marketplace_services m JOIN public.service_categories c ON c.id=m.category_id WHERE m.tenant_id=v.tenant_id AND m.service_id=v.id),
       'tags',COALESCE((SELECT m.tags FROM public.marketplace_services m WHERE m.tenant_id=v.tenant_id AND m.service_id=v.id AND m.published),'{}'::text[]),
       'price_kind',(SELECT m.price_kind FROM public.marketplace_services m WHERE m.tenant_id=v.tenant_id AND m.service_id=v.id AND m.published),
       'options',COALESCE((SELECT jsonb_agg(a.label ORDER BY a.position) FROM public.marketplace_service_attributes a WHERE a.tenant_id=v.tenant_id AND a.service_id=v.id),'[]'::jsonb),
       'warranty',(SELECT jsonb_build_object('period_days',w.period_days,'coverage',w.coverage) FROM public.warranty_policies w WHERE w.tenant_id=v.tenant_id AND w.service_id=v.id AND w.active))
       ORDER BY COALESCE(ss.sort_order,0),v.name)
     FROM public.services v LEFT JOIN public.storefront_services ss ON ss.tenant_id=v.tenant_id AND ss.service_id=v.id WHERE v.tenant_id=t.id AND v.active AND COALESCE(ss.visible,true)),'[]'::jsonb),
  'posts',COALESCE((SELECT jsonb_agg(jsonb_build_object('body',x.body,'at',x.created_at) ORDER BY x.created_at DESC)
     FROM (SELECT body,created_at FROM public.storefront_posts WHERE tenant_id=t.id AND published ORDER BY created_at DESC LIMIT 20) x),'[]'::jsonb),
  'marketplace',public.storefront_marketplace(t.id),
  'hours',(SELECT p.policy->'layers'->'tenant' FROM public.scheduling_policies p WHERE p.tenant_id=t.id),
  'regions',COALESCE((SELECT jsonb_agg(r.code ORDER BY r.code) FROM public.service_regions r WHERE r.tenant_id=t.id AND r.active),'[]'::jsonb),
  'booking_enabled',t.scheduled_enabled,
  'subscription',(SELECT jsonb_build_object('status',sb.status,'period_end',sb.period_end,'cancel_at_period_end',sb.cancel_at_period_end,'grace_days',sb.grace_days,'plan_grace_days',p.grace_days,'features',p.features) FROM public.subscriptions sb JOIN public.plans p ON p.id=sb.plan_id WHERE sb.tenant_id=t.id),
  'default_grace_days',(SELECT value FROM public.platform_settings WHERE key='default_grace_days'),
  'require_subscription',(SELECT value FROM public.platform_settings WHERE key='require_subscription'),
  'published',s.enabled)
 FROM public.tenants t JOIN public.storefront_settings s ON s.tenant_id=t.id
   -- public: published only. Preview: the signed-in owner/admin of THIS business may see its own unpublished page.
   AND (s.enabled OR (t.id=public.authenticated_tenant() AND public.request_context()->>'kind'='user' AND public.context_role() IN ('owner','admin')))
 LEFT JOIN public.tenant_branding b ON b.tenant_id=t.id
 WHERE (t.slug=p_slug OR s.username=p_slug) AND t.status IN ('trial','active')
$$;
CREATE FUNCTION public.storefront_cover(p_slug text) RETURNS TABLE(mime text,data bytea,sha256 text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT a.mime,a.data,a.sha256 FROM public.tenants t JOIN public.storefront_settings s ON s.tenant_id=t.id AND s.enabled JOIN public.tenant_branding b ON b.tenant_id=t.id
 JOIN public.tenant_assets a ON a.tenant_id=t.id AND a.id=b.cover_asset_id AND a.kind='COVER' WHERE (t.slug=p_slug OR s.username=p_slug) AND t.status IN ('trial','active')
$$;
ALTER FUNCTION public.storefront_cover(text) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.storefront_cover(text) FROM PUBLIC;
CREATE OR REPLACE FUNCTION public.storefront_logo(p_slug text) RETURNS TABLE(mime text,data bytea,sha256 text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT a.mime,a.data,a.sha256 FROM public.tenants t JOIN public.storefront_settings s ON s.tenant_id=t.id AND s.enabled JOIN public.tenant_branding b ON b.tenant_id=t.id
 JOIN public.tenant_assets a ON a.tenant_id=t.id AND a.id=b.logo_asset_id AND a.kind='LOGO' WHERE (t.slug=p_slug OR s.username=p_slug) AND t.status IN ('trial','active')
$$;

-- Marketplace service listings: published services of providers in the public directory, searchable by service, category, tag, shop name,
-- username and headline; optional category/region filters; a symptom search may add the categories it suggests. Prices only where the shop
-- states one (never for QUOTE_ONLY); reviews only from real published reviews; "direct" and "promoted" only from owner-set platform settings.
CREATE FUNCTION public.marketplace_listings(p_q text, p_suggested text[], p_category text, p_region text, p_limit integer, p_offset integer) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 WITH q AS (SELECT NULLIF(btrim(p_q),'') AS raw, '%'||replace(replace(replace(btrim(COALESCE(p_q,'')),'\','\\'),'%','\%'),'_','\_')||'%' AS pat),
 direct AS (SELECT COALESCE((SELECT array_agg(x) FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(value)='array' THEN value ELSE '[]'::jsonb END) x),'{}') AS slugs
            FROM (SELECT (SELECT value FROM public.platform_settings WHERE key='marketplace_findfix_direct') AS value) v),
 promo AS (SELECT COALESCE((SELECT array_agg(e->>'slug') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(value)='array' THEN value ELSE '[]'::jsonb END) e
                    WHERE e->>'slug' IS NOT NULL AND (e->>'until') ~ '^\d{4}-\d{2}-\d{2}$' AND (e->>'until')::date>=current_date),'{}') AS slugs
           FROM (SELECT (SELECT value FROM public.platform_settings WHERE key='marketplace_promotions') AS value) v),
 rows AS (
  SELECT m.public_id, s.name, m.headline, c.name AS category, c.code AS category_code, m.tags, m.price_kind,
    CASE WHEN m.price_kind='QUOTE_ONLY' THEN NULL ELSE s.price_satang END AS price_satang, s.first_min, m.mode, p.id AS provider_id, p.display_name, p.kind,
    u.slug, u.headline AS provider_headline, (p.verification='VERIFIED' AND p.verification_method='MANUAL_REVIEW') AS verified, m.tenant_id, u.published_at,
    EXISTS(SELECT 1 FROM direct d WHERE u.slug=ANY(d.slugs)) AS direct, EXISTS(SELECT 1 FROM promo pr WHERE u.slug=ANY(pr.slugs)) AS promoted,
    CASE WHEN (SELECT raw FROM q) IS NULL THEN 0 WHEN s.name ILIKE (SELECT pat FROM q) THEN 3 WHEN EXISTS(SELECT 1 FROM unnest(m.tags) g WHERE g ILIKE (SELECT pat FROM q)) THEN 2
         WHEN p.display_name ILIKE (SELECT pat FROM q) OR u.slug ILIKE (SELECT pat FROM q) THEN 2 WHEN m.headline ILIKE (SELECT pat FROM q) OR c.name ILIKE (SELECT pat FROM q) OR u.headline ILIKE (SELECT pat FROM q) THEN 1 ELSE 0 END AS rank
  FROM public.marketplace_services m
  JOIN public.provider_profiles p ON p.owner_tenant_id=m.tenant_id
  JOIN public.public_profiles u ON u.provider_id=p.id
  JOIN public.services s ON s.tenant_id=m.tenant_id AND s.id=m.service_id AND s.active
  JOIN public.service_categories c ON c.id=m.category_id AND c.active
  WHERE m.published AND u.status='PUBLISHED' AND p.participation='ACTIVE' AND public.public_directory_open()
    AND (p_category IS NULL OR c.code=p_category)
    AND (p_region IS NULL OR EXISTS(SELECT 1 FROM public.provider_territories t WHERE t.provider_id=p.id AND t.region_code=p_region))
 )
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',r.public_id,'name',r.name,'headline',r.headline,'category',r.category,'category_code',r.category_code,'tags',to_jsonb(r.tags),
    'price_kind',r.price_kind,'price_satang',r.price_satang,'duration_min',r.first_min,'quotation',r.mode IN ('REQUEST_QUOTATION','BOTH','INSTANT_BOOKING'),
    'direct',r.direct,'promoted',r.promoted,
    'provider',jsonb_build_object('slug',r.slug,'name',r.display_name,'kind',r.kind,'headline',r.provider_headline,'verified',r.verified,
       'regions',COALESCE((SELECT jsonb_agg(t.region_code ORDER BY t.region_code) FROM public.provider_territories t WHERE t.provider_id=r.provider_id),'[]'::jsonb),
       'reviews',(SELECT CASE WHEN count(*)=0 THEN NULL ELSE jsonb_build_object('count',count(*),'average',round(avg(v.rating)::numeric,2)) END FROM public.reviews v
                  WHERE v.status='PUBLISHED' AND v.engagement_id IN (SELECT a.engagement_id FROM public.engagement_awards a WHERE a.provider_id=r.provider_id)),
       'storefront',(SELECT COALESCE(ss.username,t.slug) FROM public.tenants t JOIN public.storefront_settings ss ON ss.tenant_id=t.id AND ss.enabled WHERE t.id=r.tenant_id AND t.status IN ('trial','active'))))
    ORDER BY r.rank DESC, r.promoted DESC,
      CASE public.fair_exposure_order() WHEN 'ROTATION_DAILY' THEN md5(r.provider_id::text||r.public_id::text||current_date::text) WHEN 'NAME' THEN lower(r.display_name) ELSE NULL END,
      CASE WHEN public.fair_exposure_order()='NEWEST' THEN r.published_at END DESC NULLS LAST, r.display_name, r.name),'[]'::jsonb)
 FROM (SELECT * FROM rows WHERE (SELECT raw FROM q) IS NULL OR rank>0 OR category_code=ANY(COALESCE(p_suggested,'{}'))
       ORDER BY rank DESC, promoted DESC, display_name, name LIMIT LEAST(GREATEST(p_limit,1),60) OFFSET GREATEST(p_offset,0)) r
$$;
ALTER FUNCTION public.marketplace_listings(text,text[],text,text,integer,integer) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.marketplace_listings(text,text[],text,text,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.marketplace_listings(text,text[],text,text,integer,integer) TO findfix_app;
GRANT SELECT ON platform_settings TO findfix_authz;
GRANT EXECUTE ON FUNCTION public.storefront_cover(text) TO findfix_app;
GRANT EXECUTE ON FUNCTION public.storefront_marketplace(uuid) TO findfix_app;
