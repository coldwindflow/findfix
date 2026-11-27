-- Rollback for 021. Destroys notification history: take a verified backup first (scripts/backup.js).
DROP TABLE notification_sandbox, notification_attempts, notifications, contact_preferences, notification_templates, notification_channel_settings;
DROP FUNCTION notifications_guard();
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
DELETE FROM schema_migrations WHERE name='021_notifications.sql';
