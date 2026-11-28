-- M06 Phase D: public technician network profiles with explicit public/private separation, ownership, moderation, reporting, unpublish and takedown.
-- The public side is a fixed PROJECTION produced by definer functions: it exposes no contact data, no internal ids and no claim that was not verified. "Verified" is shown only for MANUAL_REVIEW
-- verification (never for the synthetic test method). Ratings appear only from real published reviews. The whole directory stays closed until the owner switch public_directory_active is on.
CREATE TABLE public_profiles (
 provider_id uuid PRIMARY KEY REFERENCES provider_profiles(id), slug text NOT NULL UNIQUE CHECK(slug ~ '^[a-z0-9][a-z0-9-]{2,48}[a-z0-9]$'), headline text NOT NULL DEFAULT '' CHECK(length(headline)<=140), about text NOT NULL DEFAULT '' CHECK(length(about)<=2000),
 status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','PENDING_REVIEW','PUBLISHED','UNPUBLISHED','REJECTED','TAKEN_DOWN')), review_note text CHECK(review_note IS NULL OR length(review_note)<=500), reviewed_by uuid, reviewed_at timestamptz,
 published_at timestamptz, version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(status<>'PUBLISHED' OR (published_at IS NOT NULL AND reviewed_by IS NOT NULL))
);
CREATE TABLE public_portfolio_items (
 provider_id uuid NOT NULL REFERENCES provider_profiles(id), id uuid NOT NULL DEFAULT gen_random_uuid(), title text NOT NULL CHECK(length(title) BETWEEN 1 AND 120), description text NOT NULL DEFAULT '' CHECK(length(description)<=1000), done_on date,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(provider_id,id)
);
CREATE TABLE profile_reports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), provider_id uuid NOT NULL REFERENCES provider_profiles(id), reason text NOT NULL CHECK(reason IN ('INACCURATE','MISLEADING_VERIFICATION','INAPPROPRIATE','IMPERSONATION','OTHER')), details text NOT NULL DEFAULT '' CHECK(length(details)<=1000),
 status text NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','DISMISSED','ACTIONED')), created_at timestamptz NOT NULL DEFAULT now(), handled_by uuid, handled_at timestamptz, handling_note text CHECK(handling_note IS NULL OR length(handling_note)<=500),
 CHECK((status='OPEN')=(handled_at IS NULL))
);
CREATE TABLE profile_moderation_events (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), provider_id uuid NOT NULL REFERENCES provider_profiles(id), action text NOT NULL CHECK(length(action) BETWEEN 2 AND 40), actor_kind text NOT NULL CHECK(actor_kind IN ('OWNER','PLATFORM','SYSTEM')), actor_id uuid, detail jsonb NOT NULL DEFAULT '{}'
);
CREATE TRIGGER profile_moderation_guard BEFORE UPDATE OR DELETE ON profile_moderation_events FOR EACH ROW EXECUTE FUNCTION append_only_guard();
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['public_profiles','public_portfolio_items','profile_reports','profile_moderation_events'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY platform_read ON %I FOR SELECT TO findfix_app USING(public.platform_role() IN (''admin'',''support'') AND public.has_platform_scope(''MODERATION_ADMIN''))',t);
 END LOOP;
END $$;
-- Ownership: only the provider's own context writes its draft; it can never write its moderation state or publish itself.
CREATE POLICY owner_read ON public_profiles FOR SELECT TO findfix_app USING(provider_id=ANY(public.net_providers(false)));
CREATE POLICY owner_insert ON public_profiles FOR INSERT TO findfix_app WITH CHECK(provider_id=ANY(public.net_providers(true)) AND status='DRAFT');
CREATE POLICY owner_update ON public_profiles FOR UPDATE TO findfix_app USING(provider_id=ANY(public.net_providers(true)) AND status IN ('DRAFT','REJECTED','UNPUBLISHED','PUBLISHED','PENDING_REVIEW')) WITH CHECK(provider_id=ANY(public.net_providers(true)) AND status IN ('DRAFT','PENDING_REVIEW','UNPUBLISHED'));
CREATE POLICY platform_update ON public_profiles FOR UPDATE TO findfix_app USING(public.platform_role()='admin' AND public.has_platform_scope('MODERATION_ADMIN')) WITH CHECK(public.platform_role()='admin' AND public.has_platform_scope('MODERATION_ADMIN'));
CREATE POLICY owner_all ON public_portfolio_items FOR ALL TO findfix_app USING(provider_id=ANY(public.net_providers(true))) WITH CHECK(provider_id=ANY(public.net_providers(true)));
CREATE POLICY owner_read ON public_portfolio_items FOR SELECT TO findfix_app USING(provider_id=ANY(public.net_providers(false)));
CREATE POLICY platform_write ON profile_reports FOR UPDATE TO findfix_app USING(public.platform_role()='admin' AND public.has_platform_scope('MODERATION_ADMIN')) WITH CHECK(public.platform_role()='admin' AND public.has_platform_scope('MODERATION_ADMIN'));
CREATE POLICY platform_insert ON profile_moderation_events FOR INSERT TO findfix_app WITH CHECK(public.platform_role()='admin' AND public.has_platform_scope('MODERATION_ADMIN'));
CREATE POLICY owner_insert ON profile_moderation_events FOR INSERT TO findfix_app WITH CHECK(actor_kind='OWNER' AND provider_id=ANY(public.net_providers(true)));
CREATE POLICY owner_read ON profile_moderation_events FOR SELECT TO findfix_app USING(provider_id=ANY(public.net_providers(false)));
-- Anonymous reports are written through a system context (rate limited by the caller).
CREATE POLICY system_insert ON profile_reports FOR INSERT TO findfix_app WITH CHECK(public.request_context()->>'kind'='system' AND public.request_context()->>'scope'='public_profile');

-- The public projection (definer): explicit columns only; the directory is closed unless the owner switch is on.
GRANT SELECT ON public_profiles,public_portfolio_items,provider_capabilities,provider_territories,provider_qualifications,service_categories,reviews,engagement_awards TO findfix_authz;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['public_profiles','public_portfolio_items','provider_capabilities','provider_territories','provider_qualifications','service_categories','reviews','engagement_awards'] LOOP
  BEGIN EXECUTE format('CREATE POLICY m06_authz_read ON %I FOR SELECT TO findfix_authz USING(true)',t); EXCEPTION WHEN duplicate_object THEN NULL; END;
 END LOOP;
END $$;
CREATE FUNCTION public.public_directory_open() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE((SELECT value='true'::jsonb FROM public.platform_settings WHERE key='public_directory_active'),false)
$$;
CREATE FUNCTION public.public_profile_card(p_provider uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT jsonb_build_object(
  'slug',u.slug,'name',p.display_name,'kind',p.kind,'headline',u.headline,'published_at',u.published_at,
  'verified',(p.verification='VERIFIED' AND p.verification_method='MANUAL_REVIEW'),
  'categories',COALESCE((SELECT jsonb_agg(c.name ORDER BY c.name) FROM public.provider_capabilities pc JOIN public.service_categories c ON c.id=pc.category_id AND c.active WHERE pc.provider_id=p.id),'[]'::jsonb),
  'regions',COALESCE((SELECT jsonb_agg(t.region_code ORDER BY t.region_code) FROM public.provider_territories t WHERE t.provider_id=p.id),'[]'::jsonb),
  'reviews',(SELECT CASE WHEN count(*)=0 THEN NULL ELSE jsonb_build_object('count',count(*),'average',round(avg(r.rating)::numeric,2)) END
             FROM public.reviews r WHERE r.status='PUBLISHED' AND r.engagement_id IN (SELECT a.engagement_id FROM public.engagement_awards a WHERE a.provider_id=p.id)))
 FROM public.provider_profiles p JOIN public.public_profiles u ON u.provider_id=p.id
 WHERE p.id=p_provider AND u.status='PUBLISHED' AND p.participation='ACTIVE' AND public.public_directory_open()
$$;
CREATE FUNCTION public.public_provider_directory(p_category text, p_region text, p_verified boolean, p_q text, p_limit integer, p_offset integer) RETURNS SETOF jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT public.public_profile_card(p.id) FROM public.provider_profiles p JOIN public.public_profiles u ON u.provider_id=p.id
  WHERE u.status='PUBLISHED' AND p.participation='ACTIVE' AND public.public_directory_open()
    AND (p_category IS NULL OR EXISTS(SELECT 1 FROM public.provider_capabilities pc JOIN public.service_categories c ON c.id=pc.category_id WHERE pc.provider_id=p.id AND c.code=p_category))
    AND (p_region IS NULL OR EXISTS(SELECT 1 FROM public.provider_territories t WHERE t.provider_id=p.id AND t.region_code=p_region))
    AND (NOT COALESCE(p_verified,false) OR (p.verification='VERIFIED' AND p.verification_method='MANUAL_REVIEW'))
    AND (p_q IS NULL OR p.display_name ILIKE '%'||p_q||'%' OR u.headline ILIKE '%'||p_q||'%')
  ORDER BY u.published_at DESC,p.display_name LIMIT LEAST(GREATEST(p_limit,1),50) OFFSET GREATEST(p_offset,0)
$$;
CREATE FUNCTION public.public_provider_detail(p_slug text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT public.public_profile_card(u.provider_id)||jsonb_build_object('about',u.about,
   'qualifications',COALESCE((SELECT jsonb_agg(jsonb_build_object('name',q.name,'issuer',q.issuer) ORDER BY q.name) FROM public.provider_qualifications q WHERE q.provider_id=u.provider_id AND q.status='VERIFIED' AND q.review_method='MANUAL_REVIEW' AND (q.expires_on IS NULL OR q.expires_on>=current_date)),'[]'::jsonb),
   'portfolio',COALESCE((SELECT jsonb_agg(jsonb_build_object('title',i.title,'description',i.description,'done_on',i.done_on) ORDER BY i.created_at DESC) FROM public.public_portfolio_items i WHERE i.provider_id=u.provider_id),'[]'::jsonb))
 FROM public.public_profiles u WHERE u.slug=p_slug AND public.public_profile_card(u.provider_id) IS NOT NULL
$$;
CREATE FUNCTION public.public_provider_id(p_slug text) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT u.provider_id FROM public.public_profiles u JOIN public.provider_profiles p ON p.id=u.provider_id WHERE u.slug=p_slug AND u.status='PUBLISHED' AND p.participation='ACTIVE' AND public.public_directory_open()
$$;
ALTER FUNCTION public.public_directory_open() OWNER TO findfix_authz; ALTER FUNCTION public.public_profile_card(uuid) OWNER TO findfix_authz; ALTER FUNCTION public.public_provider_directory(text,text,boolean,text,integer,integer) OWNER TO findfix_authz;
ALTER FUNCTION public.public_provider_detail(text) OWNER TO findfix_authz; ALTER FUNCTION public.public_provider_id(text) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.public_directory_open(),public.public_profile_card(uuid),public.public_provider_directory(text,text,boolean,text,integer,integer),public.public_provider_detail(text),public.public_provider_id(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_directory_open(),public.public_provider_directory(text,text,boolean,text,integer,integer),public.public_provider_detail(text),public.public_provider_id(text) TO findfix_app;
