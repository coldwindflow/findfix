-- M01-R1: signing-key rotation with a bounded grace period.
-- The previous key is accepted only until previous_valid_until so a running process can be
-- restarted with the new key without rejecting in-flight transactions. Nothing else changes in
-- the context checks (transaction id, expiry, session/membership validation).
ALTER TABLE authz.context_key
  ADD COLUMN previous_secret bytea,
  ADD COLUMN previous_valid_until timestamptz,
  ADD COLUMN rotated_at timestamptz,
  ADD CONSTRAINT context_key_previous_pair CHECK ((previous_secret IS NULL) = (previous_valid_until IS NULL));

CREATE FUNCTION authz.signature_valid(raw text, signature text) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public,authz,pg_temp AS $$
 SELECT EXISTS(
   SELECT 1 FROM authz.context_key k
    WHERE k.singleton
      AND (encode(public.hmac(convert_to(raw,'UTF8'),k.secret,'sha256'),'hex')=signature
       OR (k.previous_secret IS NOT NULL AND k.previous_valid_until>statement_timestamp()
           AND encode(public.hmac(convert_to(raw,'UTF8'),k.previous_secret,'sha256'),'hex')=signature)))
$$;
ALTER FUNCTION authz.signature_valid(text,text) OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION authz.signature_valid(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authz.signature_valid(text,text) TO findfix_authz;

CREATE OR REPLACE FUNCTION public.authenticated_tenant() RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE raw text; signature text; context jsonb; tenant uuid; subject uuid;
BEGIN
 raw:=current_setting('app.context',true); signature:=current_setting('app.signature',true);
 IF raw IS NULL OR raw='' OR signature IS NULL OR signature='' THEN RETURN NULL; END IF;
 IF NOT authz.signature_valid(raw,signature) THEN RETURN NULL; END IF;
 context:=raw::jsonb;
 IF context->>'tx'<>txid_current()::text OR (context->>'expires')::bigint<extract(epoch from statement_timestamp()) OR (context->>'expires')::bigint>extract(epoch from statement_timestamp())+120 THEN RETURN NULL; END IF;
 tenant:=(context->>'tenant')::uuid;
 IF context->>'kind'='system' THEN
  IF context->>'scope'<>'offer-expiry' OR NOT EXISTS(SELECT 1 FROM public.tenants WHERE id=tenant AND status IN ('trial','active')) THEN RETURN NULL; END IF;
  RETURN tenant;
 END IF;
 IF context->>'kind'<>'user' OR context->>'scope'<>'request' THEN RETURN NULL; END IF;
 subject:=(context->>'user')::uuid;
 IF NOT EXISTS(SELECT 1 FROM public.sessions s JOIN public.memberships m ON m.tenant_id=s.tenant_id AND m.user_id=s.user_id
   JOIN public.tenants t ON t.id=m.tenant_id WHERE s.token_hash=context->>'session' AND s.tenant_id=tenant AND s.user_id=subject AND s.expires_at>statement_timestamp() AND m.active AND t.status<>'closed') THEN RETURN NULL; END IF;
 RETURN tenant;
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.request_context() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE raw text; signature text; ctx jsonb;
BEGIN
 raw:=current_setting('app.context',true);signature:=current_setting('app.signature',true);
 IF raw IS NULL OR raw='' OR signature IS NULL OR signature='' THEN RETURN NULL; END IF;
 IF NOT authz.signature_valid(raw,signature) THEN RETURN NULL; END IF;
 ctx:=raw::jsonb;
 IF ctx->>'tx'<>txid_current()::text OR (ctx->>'expires')::bigint<extract(epoch from statement_timestamp()) OR (ctx->>'expires')::bigint>extract(epoch from statement_timestamp())+120 THEN RETURN NULL; END IF;
 RETURN ctx;
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RETURN NULL;
END $$;
