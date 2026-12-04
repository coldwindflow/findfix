-- FINDFIX-MULTISERVICE-VISUAL-TRANSFORMATION-001 (finalization): configurable service requirements for INSTANT booking.
-- Additive only. The business still defines generic questions (no trade rule in the platform). New:
--  * MULTISELECT answers.
--  * affects: what an answer changes in the existing booking engine. QUANTITY = the answer IS the booking quantity (the engine's existing per-unit price and
--    first/additional-minute duration, and therefore availability). PRICE = the answer changes the price in a way the engine cannot compute; such a service
--    cannot be booked instantly (quotation workflow only). NONE = information for the provider.
--  * jobs.booking_requirements: the snapshot (definitions' labels/units/kinds + answers + config hash) written once at booking; immutable afterwards.
--  * Public projection: config_hash (the customer's form must match the current configuration at confirmation) and instant_available=false when any PRICE question exists.
--  * public_category_counts(): active categories with the number of providers visible in the public directory (same eligibility as the directory itself).
ALTER TABLE marketplace_service_attributes DROP CONSTRAINT marketplace_service_attributes_kind_check;
ALTER TABLE marketplace_service_attributes ADD CONSTRAINT marketplace_service_attributes_kind_check CHECK(kind IN ('TEXT','NUMBER','SELECT','MULTISELECT','BOOLEAN'));
ALTER TABLE marketplace_service_attributes ADD CONSTRAINT marketplace_service_attributes_multiselect_options CHECK(kind<>'MULTISELECT' OR (jsonb_typeof(options)='array' AND jsonb_array_length(options) BETWEEN 1 AND 30));
ALTER TABLE marketplace_service_attributes ADD COLUMN affects text NOT NULL DEFAULT 'NONE' CHECK(affects IN ('NONE','QUANTITY','PRICE'));
ALTER TABLE marketplace_service_attributes ADD CONSTRAINT marketplace_service_attributes_quantity_number CHECK(affects<>'QUANTITY' OR (kind='NUMBER' AND required AND min_value>=1 AND max_value<=20));
CREATE UNIQUE INDEX marketplace_service_attributes_one_quantity ON marketplace_service_attributes(tenant_id,service_id) WHERE affects='QUANTITY';

ALTER TABLE jobs ADD COLUMN booking_requirements jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(booking_requirements)='object' AND pg_column_size(booking_requirements)<=8192);
CREATE FUNCTION jobs_requirements_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
BEGIN
 IF OLD.booking_requirements<>'{}'::jsonb AND NEW.booking_requirements IS DISTINCT FROM OLD.booking_requirements THEN RAISE EXCEPTION 'REQUIREMENTS_IMMUTABLE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION jobs_requirements_guard() OWNER TO findfix_authz; REVOKE ALL ON FUNCTION jobs_requirements_guard() FROM PUBLIC;
CREATE TRIGGER jobs_requirements_guard BEFORE UPDATE OF booking_requirements ON jobs FOR EACH ROW EXECUTE FUNCTION jobs_requirements_guard();

CREATE OR REPLACE FUNCTION public.marketplace_public_services(p_slug text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',m.public_id,'name',s.name,'headline',m.headline,'mode',m.mode,'category',c.name,'category_code',c.code,'price_kind',m.price_kind,
   'price_satang',CASE WHEN m.price_kind='QUOTE_ONLY' THEN NULL ELSE s.price_satang END,'first_min',s.first_min,'additional_min',s.additional_min,
   'group',(SELECT g.name FROM public.service_comparison_groups g WHERE g.id=m.comparison_group AND g.active),
   'instant_available',(m.mode IN ('INSTANT_BOOKING','BOTH') AND public.marketplace_tenant_open(m.tenant_id) AND NOT EXISTS(SELECT 1 FROM public.marketplace_service_attributes x WHERE x.tenant_id=m.tenant_id AND x.service_id=m.service_id AND x.affects='PRICE')),
   'attributes',a.list,'config_hash',md5(a.list::text)) ORDER BY s.name),'[]'::jsonb)
 FROM public.marketplace_services m
 JOIN public.provider_profiles p ON p.owner_tenant_id=m.tenant_id AND p.id=public.public_provider_id(p_slug)
 JOIN public.services s ON s.tenant_id=m.tenant_id AND s.id=m.service_id AND s.active
 JOIN public.service_categories c ON c.id=m.category_id
 CROSS JOIN LATERAL (SELECT COALESCE(jsonb_agg(jsonb_build_object('key',x.key,'label',x.label,'kind',x.kind,'required',x.required,'unit',x.unit,'min',x.min_value,'max',x.max_value,'options',x.options,'affects',x.affects) ORDER BY x.position,x.key),'[]'::jsonb) AS list
   FROM public.marketplace_service_attributes x WHERE x.tenant_id=m.tenant_id AND x.service_id=m.service_id) a
 WHERE m.published
$$;

CREATE FUNCTION public.public_category_counts() RETURNS TABLE(code text, name text, providers integer) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT c.code,c.name,(SELECT count(*)::int FROM public.provider_capabilities pc JOIN public.provider_profiles p ON p.id=pc.provider_id JOIN public.public_profiles u ON u.provider_id=p.id
   WHERE pc.category_id=c.id AND u.status='PUBLISHED' AND p.participation='ACTIVE' AND public.public_profile_card(p.id) IS NOT NULL)
 FROM public.service_categories c WHERE c.active AND public.public_directory_open() ORDER BY c.name
$$;
ALTER FUNCTION public.public_category_counts() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.public_category_counts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_category_counts() TO findfix_app;
