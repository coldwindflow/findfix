-- Refuses to run while booking snapshots or new-only attribute settings exist: they would be lost or violate the restored constraints.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM jobs WHERE booking_requirements<>'{}'::jsonb) THEN RAISE EXCEPTION 'BOOKING_REQUIREMENTS_PRESENT'; END IF;
 IF EXISTS(SELECT 1 FROM marketplace_service_attributes WHERE kind='MULTISELECT' OR affects<>'NONE') THEN RAISE EXCEPTION 'ATTRIBUTE_SETTINGS_PRESENT'; END IF;
END $$;
DROP FUNCTION IF EXISTS public.public_category_counts();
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
DROP TRIGGER IF EXISTS jobs_requirements_guard ON jobs;
DROP FUNCTION IF EXISTS jobs_requirements_guard();
ALTER TABLE jobs DROP COLUMN IF EXISTS booking_requirements;
DROP INDEX IF EXISTS marketplace_service_attributes_one_quantity;
ALTER TABLE marketplace_service_attributes DROP CONSTRAINT IF EXISTS marketplace_service_attributes_quantity_number;
ALTER TABLE marketplace_service_attributes DROP COLUMN IF EXISTS affects;
ALTER TABLE marketplace_service_attributes DROP CONSTRAINT IF EXISTS marketplace_service_attributes_multiselect_options;
ALTER TABLE marketplace_service_attributes DROP CONSTRAINT marketplace_service_attributes_kind_check;
ALTER TABLE marketplace_service_attributes ADD CONSTRAINT marketplace_service_attributes_kind_check CHECK(kind IN ('TEXT','NUMBER','SELECT','BOOLEAN'));
DELETE FROM schema_migrations WHERE name='058_booking_requirements.sql';
