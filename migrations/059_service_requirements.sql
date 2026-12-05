-- FINDFIX-SHARED-SERVICE-REQUIREMENTS-001: service requirements are a property of the SERVICE, used by every booking channel (OWN customer, staff,
-- storefront preview, Marketplace). Additive only: one definition of the requirement list and its hash, shared by the tenant booking engine (RLS applies:
-- SECURITY INVOKER) and the public Marketplace projection, so both compute the same configuration hash.
-- The table keeps its historical name (marketplace_service_attributes); it is not Marketplace-specific: rows exist per tenant service whether or not
-- the service is published anywhere.
COMMENT ON TABLE marketplace_service_attributes IS 'Service requirements (booking questions) per tenant service; shared by OWN and Marketplace bookings; historical name.';

CREATE FUNCTION public.service_requirement_list(p_tenant uuid, p_service uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT COALESCE(jsonb_agg(jsonb_build_object('key',x.key,'label',x.label,'kind',x.kind,'required',x.required,'unit',x.unit,'min',x.min_value,'max',x.max_value,'options',x.options,'affects',x.affects) ORDER BY x.position,x.key),'[]'::jsonb)
 FROM public.marketplace_service_attributes x WHERE x.tenant_id=p_tenant AND x.service_id=p_service
$$;
REVOKE ALL ON FUNCTION public.service_requirement_list(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.service_requirement_list(uuid,uuid) TO findfix_app, findfix_authz;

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
 CROSS JOIN LATERAL (SELECT public.service_requirement_list(m.tenant_id,m.service_id) AS list) a
 WHERE m.published
$$;
