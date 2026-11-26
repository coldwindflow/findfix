-- Explicitly put pg_temp last: an implicit temporary schema must not shadow
-- identity/calendar relations inside SECURITY DEFINER helpers.
ALTER FUNCTION public.authenticated_tenant() SET search_path=pg_catalog,public,authz,pg_temp;
ALTER FUNCTION public.resource_available(uuid,timestamptz,timestamptz,uuid) SET search_path=pg_catalog,public,authz,pg_temp;
ALTER FUNCTION public.request_context() SET search_path=pg_catalog,public,authz,pg_temp;
ALTER FUNCTION public.auth_subject() SET search_path=pg_catalog,public,authz,pg_temp;
ALTER FUNCTION public.context_role() SET search_path=pg_catalog,public,authz,pg_temp;
ALTER FUNCTION public.same_tenant_member(uuid) SET search_path=pg_catalog,public,authz,pg_temp;
ALTER FUNCTION public.lock_actor() SET search_path=pg_catalog,public,authz,pg_temp;
ALTER FUNCTION public.lock_invitation() SET search_path=pg_catalog,public,authz,pg_temp;
