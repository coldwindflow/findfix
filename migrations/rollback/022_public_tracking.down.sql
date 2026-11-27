-- Rollback for 022. Invalidates every issued tracking link; take a verified backup first (scripts/backup.js).
DROP FUNCTION public.tracking_view(text);
DROP POLICY tracking_helper_read ON jobs;
REVOKE SELECT(id,tenant_id,state,start_at,duration_min,snapshot,technician_id) ON jobs FROM findfix_authz;
DROP TABLE tracking_links;
DELETE FROM schema_migrations WHERE name='022_public_tracking.sql';
