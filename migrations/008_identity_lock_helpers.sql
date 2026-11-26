-- PostgreSQL applies UPDATE policies to SELECT FOR SHARE/UPDATE. Keep identity
-- writes restricted; acquire only authenticated identity locks through narrow helpers.
GRANT UPDATE ON sessions,memberships,tenants,invitations TO findfix_authz;
CREATE POLICY identity_helper_locks ON sessions FOR UPDATE TO findfix_authz USING(true) WITH CHECK(false);
CREATE POLICY identity_helper_locks ON memberships FOR UPDATE TO findfix_authz USING(true) WITH CHECK(false);
CREATE POLICY identity_helper_locks ON tenants FOR UPDATE TO findfix_authz USING(true) WITH CHECK(false);
CREATE POLICY identity_helper_locks ON invitations FOR UPDATE TO findfix_authz USING(true) WITH CHECK(false);
CREATE FUNCTION public.lock_actor() RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,authz AS $$
DECLARE ctx jsonb; tenant uuid;
BEGIN
 ctx:=public.request_context();IF ctx->>'kind'<>'user' THEN RETURN false; END IF;
 tenant:=public.authenticated_tenant();IF tenant IS NULL THEN RETURN false; END IF;
 PERFORM 1 FROM sessions WHERE token_hash=ctx->>'session' FOR SHARE;
 PERFORM 1 FROM memberships WHERE tenant_id=tenant AND user_id=(ctx->>'user')::uuid FOR SHARE;
 PERFORM 1 FROM tenants WHERE id=tenant FOR SHARE;
 RETURN public.authenticated_tenant() IS NOT NULL;
END $$;
ALTER FUNCTION public.lock_actor() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.lock_actor() FROM PUBLIC;
CREATE FUNCTION public.lock_invitation() RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,authz AS $$
DECLARE ctx jsonb;
BEGIN
 ctx:=public.request_context();IF ctx->>'kind'<>'auth' OR ctx->>'scope'<>'invite-read' THEN RETURN false; END IF;
 PERFORM 1 FROM invitations WHERE token_hash=ctx->>'invite' AND used_at IS NULL AND expires_at>statement_timestamp() FOR UPDATE;
 RETURN FOUND;
END $$;
ALTER FUNCTION public.lock_invitation() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION public.lock_invitation() FROM PUBLIC;
