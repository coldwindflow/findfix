-- M04 Phase A: anonymous storefront availability. The page may list the services a visitor can ask about (with ids) and nothing else:
-- no technician, no customer, no schedule detail. Availability itself is computed by the existing scheduling engine in a throw-away customer context.
CREATE FUNCTION public.storefront_service_ids(p_slug text) RETURNS TABLE(id uuid, name text, duration_min integer, price_satang integer) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT v.id,v.name,v.first_min,CASE WHEN s.show_prices THEN v.price_satang END
 FROM public.tenants t JOIN public.storefront_settings s ON s.tenant_id=t.id AND s.enabled
 JOIN public.services v ON v.tenant_id=t.id AND v.active
 LEFT JOIN public.storefront_services ss ON ss.tenant_id=v.tenant_id AND ss.service_id=v.id
 WHERE t.slug=p_slug AND t.status IN ('trial','active') AND COALESCE(ss.visible,true)
 ORDER BY COALESCE(ss.sort_order,0),v.name
$$;
ALTER FUNCTION public.storefront_service_ids(text) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.storefront_service_ids(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.storefront_service_ids(text) TO findfix_app;
