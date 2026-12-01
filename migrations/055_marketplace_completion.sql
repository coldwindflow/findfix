-- FINDFIX-MP-003: Marketplace final functional closure. Backward compatible: new columns have safe defaults, every new table starts empty, nothing becomes public by itself, and the
-- existing gates (network switch, directory switch, provider eligibility, tenant Marketplace channel) are unchanged. Rollback in migrations/rollback/055.
-- 1. Platform-defined comparison groups: prices are compared only between services that a provider declared as the SAME configuration. Groups are reference data owned by the platform
--    (written with the owner role, read-only to the application); a tenant can only choose among them.
CREATE TABLE service_comparison_groups (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text NOT NULL UNIQUE CHECK(code ~ '^[a-z0-9][a-z0-9_-]{1,59}$'), name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
 description text NOT NULL DEFAULT '' CHECK(length(description)<=400), category_id uuid NOT NULL REFERENCES service_categories(id), active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE service_comparison_groups ENABLE ROW LEVEL SECURITY; ALTER TABLE service_comparison_groups FORCE ROW LEVEL SECURITY;
CREATE POLICY read_all ON service_comparison_groups FOR SELECT TO findfix_app USING(active);
CREATE POLICY helper_read ON service_comparison_groups FOR SELECT TO findfix_authz USING(true);
GRANT SELECT ON service_comparison_groups TO findfix_app, findfix_authz;

-- 2. How a published service is priced publicly. INSTANT_BOOKING is always FIXED (the price confirmed at booking is binding); a quotation-only service never states a comparable price.
ALTER TABLE marketplace_services ADD COLUMN price_kind text NOT NULL DEFAULT 'STARTING' CHECK(price_kind IN ('FIXED','STARTING','QUOTE_ONLY')), ADD COLUMN comparison_group uuid REFERENCES service_comparison_groups(id);
UPDATE marketplace_services SET price_kind='FIXED' WHERE mode='INSTANT_BOOKING';
ALTER TABLE marketplace_services ADD CONSTRAINT marketplace_price_kind_mode CHECK((mode='INSTANT_BOOKING' AND price_kind='FIXED') OR (mode='BOTH') OR (mode='REQUEST_QUOTATION' AND price_kind IN ('STARTING','QUOTE_ONLY')));

-- 3. Tenant-configurable service attributes (structured requirements of a request). Generic: the platform knows nothing about any particular trade.
CREATE TABLE marketplace_service_attributes (
 tenant_id uuid NOT NULL, service_id uuid NOT NULL, key text NOT NULL CHECK(key ~ '^[a-z][a-z0-9_]{1,39}$'), label text NOT NULL CHECK(length(label) BETWEEN 1 AND 80),
 kind text NOT NULL CHECK(kind IN ('TEXT','NUMBER','SELECT','BOOLEAN')), required boolean NOT NULL DEFAULT false, unit text NOT NULL DEFAULT '' CHECK(length(unit)<=20),
 min_value numeric, max_value numeric, options jsonb NOT NULL DEFAULT '[]', position integer NOT NULL DEFAULT 0 CHECK(position BETWEEN 0 AND 99),
 PRIMARY KEY(tenant_id,service_id,key), FOREIGN KEY(tenant_id,service_id) REFERENCES services(tenant_id,id),
 CHECK(kind<>'SELECT' OR (jsonb_typeof(options)='array' AND jsonb_array_length(options) BETWEEN 1 AND 30)), CHECK(min_value IS NULL OR max_value IS NULL OR min_value<=max_value)
);
DO $$ DECLARE adm text:='public.context_role() IN (''owner'',''admin'')';
BEGIN
 ALTER TABLE marketplace_service_attributes ENABLE ROW LEVEL SECURITY; ALTER TABLE marketplace_service_attributes FORCE ROW LEVEL SECURITY;
 CREATE POLICY read_scope ON marketplace_service_attributes FOR SELECT USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='user');
 EXECUTE format('CREATE POLICY manage_scope ON marketplace_service_attributes FOR ALL USING(tenant_id=public.authenticated_tenant() AND %s) WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',adm,adm);
END $$;
CREATE POLICY marketplace_helper ON marketplace_service_attributes FOR SELECT TO findfix_authz USING(true);
GRANT SELECT ON marketplace_service_attributes TO findfix_authz;
CREATE POLICY marketplace_helper ON warranty_policies FOR SELECT TO findfix_authz USING(true);
GRANT SELECT ON warranty_policies TO findfix_authz;

-- 4. Two request modes. OPEN_REQUEST: every eligible matching provider sees it. TARGETED_REQUEST: only the one selected provider sees it and only that provider may quote.
--    Structured requirements are stored as a snapshot (labels and units included) so a later change of the service form never rewrites what the customer asked for.
ALTER TABLE service_requests ADD COLUMN request_mode text NOT NULL DEFAULT 'OPEN_REQUEST' CHECK(request_mode IN ('OPEN_REQUEST','TARGETED_REQUEST')),
 ADD COLUMN target_provider_id uuid REFERENCES provider_profiles(id), ADD COLUMN requirements jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(requirements)='object' AND pg_column_size(requirements)<=8192),
 ADD CONSTRAINT service_requests_target CHECK((request_mode='TARGETED_REQUEST')=(target_provider_id IS NOT NULL));
CREATE INDEX service_requests_target ON service_requests(target_provider_id) WHERE target_provider_id IS NOT NULL;
CREATE FUNCTION requests_targeting_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF NEW.request_mode<>OLD.request_mode OR NEW.target_provider_id IS DISTINCT FROM OLD.target_provider_id OR NEW.requirements IS DISTINCT FROM OLD.requirements THEN RAISE EXCEPTION 'REQUEST_IMMUTABLE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION requests_targeting_guard() OWNER TO findfix_authz; REVOKE ALL ON FUNCTION requests_targeting_guard() FROM PUBLIC;
CREATE TRIGGER requests_targeting_guard BEFORE UPDATE ON service_requests FOR EACH ROW EXECUTE FUNCTION requests_targeting_guard();
CREATE FUNCTION quotations_targeted_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE t uuid;
BEGIN
 SELECT target_provider_id INTO t FROM service_requests WHERE id=NEW.request_id;
 IF t IS NOT NULL AND t<>NEW.provider_id THEN RAISE EXCEPTION 'PROVIDER_NOT_MATCHED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION quotations_targeted_guard() OWNER TO findfix_authz; REVOKE ALL ON FUNCTION quotations_targeted_guard() FROM PUBLIC;
CREATE TRIGGER quotations_targeted_guard BEFORE INSERT ON provider_quotations FOR EACH ROW EXECUTE FUNCTION quotations_targeted_guard();
-- The provider inbox: a targeted request is returned to the selected provider only.
DROP FUNCTION public.network_open_requests();
CREATE FUNCTION public.network_open_requests() RETURNS TABLE(provider_id uuid, request_id uuid, category_id uuid, category_name text, title text, description text, region_code text, preferred_date date, preferred_window text, expires_at timestamptz, request_mode text, requirements jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT p.provider_id,r.id,r.category_id,c.name,r.title,r.description,r.region_code,r.preferred_date,r.preferred_window,r.expires_at,r.request_mode,r.requirements
 FROM unnest(public.net_providers(false)) AS p(provider_id)
 JOIN public.service_requests r ON r.status='OPEN' AND r.channel='MARKETPLACE' AND r.expires_at>now() AND (r.target_provider_id IS NULL OR r.target_provider_id=p.provider_id)
 JOIN public.service_categories c ON c.id=r.category_id AND c.active
 WHERE public.network_active() AND public.provider_eligible(p.provider_id)
   AND EXISTS(SELECT 1 FROM public.provider_capabilities pc WHERE pc.provider_id=p.provider_id AND pc.category_id=r.category_id)
   AND EXISTS(SELECT 1 FROM public.provider_territories pt WHERE pt.provider_id=p.provider_id AND pt.region_code=r.region_code)
$$;
ALTER FUNCTION public.network_open_requests() OWNER TO findfix_authz; REVOKE ALL ON FUNCTION public.network_open_requests() FROM PUBLIC; GRANT EXECUTE ON FUNCTION public.network_open_requests() TO findfix_app;

-- 5. Public projections (only published services of providers visible in the public directory; opaque ids; no tenant ids).
CREATE OR REPLACE FUNCTION public.marketplace_public_services(p_slug text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',m.public_id,'name',s.name,'headline',m.headline,'mode',m.mode,'category',c.name,'category_code',c.code,'price_kind',m.price_kind,
   'price_satang',CASE WHEN m.price_kind='QUOTE_ONLY' THEN NULL ELSE s.price_satang END,'first_min',s.first_min,'additional_min',s.additional_min,
   'group',(SELECT g.name FROM public.service_comparison_groups g WHERE g.id=m.comparison_group AND g.active),
   'instant_available',(m.mode IN ('INSTANT_BOOKING','BOTH') AND public.marketplace_tenant_open(m.tenant_id)),
   'attributes',COALESCE((SELECT jsonb_agg(jsonb_build_object('key',a.key,'label',a.label,'kind',a.kind,'required',a.required,'unit',a.unit,'min',a.min_value,'max',a.max_value,'options',a.options) ORDER BY a.position,a.key)
     FROM public.marketplace_service_attributes a WHERE a.tenant_id=m.tenant_id AND a.service_id=m.service_id),'[]'::jsonb)) ORDER BY s.name),'[]'::jsonb)
 FROM public.marketplace_services m
 JOIN public.provider_profiles p ON p.owner_tenant_id=m.tenant_id AND p.id=public.public_provider_id(p_slug)
 JOIN public.services s ON s.tenant_id=m.tenant_id AND s.id=m.service_id AND s.active
 JOIN public.service_categories c ON c.id=m.category_id
 WHERE m.published
$$;
-- Comparison groups and the cross-provider comparison. A row appears only for a published service whose provider declared the SAME comparison group; QUOTE_ONLY rows carry no price.
CREATE FUNCTION public.marketplace_comparison_groups(p_category text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE(jsonb_agg(jsonb_build_object('code',g.code,'name',g.name,'description',g.description,'category',c.name,'category_code',c.code,
   'providers',(SELECT count(*) FROM public.marketplace_services m JOIN public.provider_profiles p ON p.owner_tenant_id=m.tenant_id JOIN public.public_profiles u ON u.provider_id=p.id
      WHERE m.comparison_group=g.id AND m.published AND u.status='PUBLISHED' AND p.participation='ACTIVE')) ORDER BY c.name,g.name),'[]'::jsonb)
 FROM public.service_comparison_groups g JOIN public.service_categories c ON c.id=g.category_id AND c.active
 WHERE g.active AND public.public_directory_open() AND (p_category IS NULL OR c.code=p_category)
$$;
CREATE FUNCTION public.marketplace_compare(p_group text, p_region text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE(jsonb_agg(row ORDER BY ord1,ord2,ord3),'[]'::jsonb) FROM (
  SELECT jsonb_build_object('provider_slug',u.slug,'provider_name',p.display_name,'verified',(p.verification='VERIFIED' AND p.verification_method='MANUAL_REVIEW'),
     'reviews',(SELECT CASE WHEN count(*)=0 THEN NULL ELSE jsonb_build_object('count',count(*),'average',round(avg(r.rating)::numeric,2)) END FROM public.reviews r
                WHERE r.status='PUBLISHED' AND r.engagement_id IN (SELECT a.engagement_id FROM public.engagement_awards a WHERE a.provider_id=p.id)),
     'service_id',m.public_id,'service_name',s.name,'scope',m.headline,'mode',m.mode,'price_kind',m.price_kind,'price_satang',CASE WHEN m.price_kind='QUOTE_ONLY' THEN NULL ELSE s.price_satang END,
     'first_min',s.first_min,'additional_min',s.additional_min,'instant_available',(m.mode IN ('INSTANT_BOOKING','BOTH') AND public.marketplace_tenant_open(m.tenant_id)),
     'options',COALESCE((SELECT jsonb_agg(a.label ORDER BY a.position,a.key) FROM public.marketplace_service_attributes a WHERE a.tenant_id=m.tenant_id AND a.service_id=m.service_id),'[]'::jsonb),
     'warranty',(SELECT jsonb_build_object('period_days',w.period_days,'coverage',w.coverage) FROM public.warranty_policies w WHERE w.tenant_id=m.tenant_id AND w.service_id=m.service_id AND w.active)) AS row,
   CASE public.fair_exposure_order() WHEN 'ROTATION_DAILY' THEN md5(p.id::text||current_date::text) WHEN 'NAME' THEN lower(p.display_name) ELSE NULL END AS ord1,
   CASE WHEN public.fair_exposure_order()='NEWEST' THEN u.published_at END AS ord2, p.display_name AS ord3
  FROM public.service_comparison_groups g
  JOIN public.marketplace_services m ON m.comparison_group=g.id AND m.published
  JOIN public.provider_profiles p ON p.owner_tenant_id=m.tenant_id
  JOIN public.public_profiles u ON u.provider_id=p.id AND u.status='PUBLISHED'
  JOIN public.services s ON s.tenant_id=m.tenant_id AND s.id=m.service_id AND s.active
  WHERE g.code=p_group AND g.active AND p.participation='ACTIVE' AND public.public_directory_open()
    AND (p_region IS NULL OR EXISTS(SELECT 1 FROM public.provider_territories t WHERE t.provider_id=p.id AND t.region_code=p_region))
 ) q
$$;
-- A request target: the provider (and optionally one published quotation-capable service of it) that a TARGETED_REQUEST may be addressed to.
CREATE FUNCTION public.marketplace_request_target(p_slug text, p_public uuid) RETURNS TABLE(provider_id uuid, tenant_id uuid, service_id uuid, category_id uuid, service_name text, price_kind text, price_satang integer, mode text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT p.id,p.owner_tenant_id,m.service_id,m.category_id,s.name,m.price_kind,CASE WHEN m.price_kind='QUOTE_ONLY' THEN NULL ELSE s.price_satang END,m.mode
 FROM public.provider_profiles p
 LEFT JOIN public.marketplace_services m ON m.public_id=p_public AND m.tenant_id=p.owner_tenant_id AND m.published AND m.mode IN ('REQUEST_QUOTATION','BOTH')
 LEFT JOIN public.services s ON s.tenant_id=m.tenant_id AND s.id=m.service_id AND s.active
 WHERE p.id=public.public_provider_id(p_slug) AND public.provider_eligible(p.id) AND (p_public IS NULL OR m.service_id IS NOT NULL)
$$;
-- Reviews: the customer may consent to showing the TEXT and choose a display alias. Nothing existing becomes public (consent defaults to false) and the text appears only while the
-- Founder-controlled switch review_text_public_active is on AND a moderator published the review.
ALTER TABLE reviews ADD COLUMN display_alias text CHECK(display_alias IS NULL OR length(display_alias) BETWEEN 1 AND 40), ADD COLUMN text_public boolean NOT NULL DEFAULT false;
INSERT INTO platform_settings(key,value) VALUES('review_text_public_active','false');
CREATE FUNCTION public.marketplace_public_reviews(p_slug text, p_limit integer) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE(jsonb_agg(jsonb_build_object('rating',q.rating,'body',q.body,'alias',COALESCE(q.display_alias,'ลูกค้า'),'date',q.created_at::date) ORDER BY q.created_at DESC),'[]'::jsonb) FROM (
  SELECT r.rating,r.body,r.display_alias,r.created_at FROM public.reviews r
  WHERE r.status='PUBLISHED' AND r.text_public AND r.body<>'' AND public.public_directory_open()
    AND COALESCE((SELECT value='true'::jsonb FROM public.platform_settings WHERE key='review_text_public_active'),false)
    AND r.engagement_id IN (SELECT a.engagement_id FROM public.engagement_awards a WHERE a.provider_id=public.public_provider_id(p_slug))
  ORDER BY r.created_at DESC LIMIT LEAST(GREATEST(p_limit,1),50)) q
$$;
-- 6. Customer lifecycle inside the Marketplace: which providers hold a CUSTOMER membership of the signed-in network user (used to open the existing customer views through one bridge).
CREATE FUNCTION public.marketplace_my_providers() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE(jsonb_agg(jsonb_build_object('slug',u.slug,'name',p.display_name) ORDER BY p.display_name),'[]'::jsonb)
 FROM public.memberships m JOIN public.provider_profiles p ON p.owner_tenant_id=m.tenant_id JOIN public.public_profiles u ON u.provider_id=p.id
 WHERE m.user_id=public.net_actor() AND m.role='customer' AND u.status='PUBLISHED'
$$;
CREATE FUNCTION public.marketplace_my_tenant(p_slug text) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT m.tenant_id FROM public.memberships m JOIN public.provider_profiles p ON p.owner_tenant_id=m.tenant_id
 WHERE m.user_id=public.net_actor() AND m.role='customer' AND p.id=public.public_provider_id(p_slug)
$$;
-- 7. Notifying the selected provider of a targeted request: an IN_APP notification row for the provider tenant's decision makers (no e-mail, SMS, LINE or push is sent).
CREATE POLICY marketplace_notify ON notifications FOR INSERT TO findfix_authz WITH CHECK(true);
GRANT INSERT ON notifications TO findfix_authz;
CREATE FUNCTION public.marketplace_notify_targeted(p_request uuid) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE r record; n integer;
BEGIN
 SELECT sr.id,sr.title,sr.consumer_user_id,p.owner_tenant_id INTO r FROM public.service_requests sr JOIN public.provider_profiles p ON p.id=sr.target_provider_id
  WHERE sr.id=p_request AND sr.consumer_user_id=public.net_actor() AND sr.request_mode='TARGETED_REQUEST';
 IF NOT FOUND OR r.owner_tenant_id IS NULL THEN RETURN 0; END IF;
 INSERT INTO public.notifications(tenant_id,event_type,entity_id,recipient_kind,user_id,channel,classification,purpose,legal_basis,subject,body,status,idempotency_key,sent_at,delivered_at,provider)
  SELECT m.tenant_id,'marketplace.targeted_request',r.id,'user',m.user_id,'IN_APP','transactional','marketplace_request','contract','คำขอใบเสนอราคาที่ส่งถึงคุณโดยตรง',
         'มีลูกค้า Marketplace ส่งคำขอใบเสนอราคาถึงคุณโดยตรง: '||left(r.title,120),'delivered','targeted:'||r.id||':'||m.user_id,now(),now(),'in_app'
  FROM public.memberships m WHERE m.tenant_id=r.owner_tenant_id AND m.role IN ('owner','admin','dispatcher') ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS n=ROW_COUNT; RETURN n;
END $$;
ALTER FUNCTION public.marketplace_comparison_groups(text) OWNER TO findfix_authz; ALTER FUNCTION public.marketplace_compare(text,text) OWNER TO findfix_authz; ALTER FUNCTION public.marketplace_request_target(text,uuid) OWNER TO findfix_authz;
ALTER FUNCTION public.marketplace_public_reviews(text,integer) OWNER TO findfix_authz; ALTER FUNCTION public.marketplace_my_providers() OWNER TO findfix_authz; ALTER FUNCTION public.marketplace_my_tenant(text) OWNER TO findfix_authz;
ALTER FUNCTION public.marketplace_notify_targeted(uuid) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.marketplace_comparison_groups(text),public.marketplace_compare(text,text),public.marketplace_request_target(text,uuid),public.marketplace_public_reviews(text,integer),public.marketplace_my_providers(),public.marketplace_my_tenant(text),public.marketplace_notify_targeted(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.marketplace_comparison_groups(text),public.marketplace_compare(text,text),public.marketplace_request_target(text,uuid),public.marketplace_public_reviews(text,integer),public.marketplace_my_providers(),public.marketplace_my_tenant(text),public.marketplace_notify_targeted(uuid) TO findfix_app;
