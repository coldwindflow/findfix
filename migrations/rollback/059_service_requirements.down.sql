-- Restores the 058 projection (identical output: the same object and hash, written inline) and removes the shared list function.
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
DROP FUNCTION IF EXISTS public.service_requirement_list(uuid,uuid);
COMMENT ON TABLE marketplace_service_attributes IS NULL;
DELETE FROM schema_migrations WHERE name='059_service_requirements.sql';
