-- Rollback for 039.
DROP POLICY authz_transfer_alloc ON allocations;
DROP POLICY authz_transfer_jobs ON jobs;
DROP POLICY authz_transfer_jobs_update ON jobs;
REVOKE UPDATE(active) ON allocations FROM findfix_authz;
REVOKE UPDATE(transfer_status,updated_at) ON jobs FROM findfix_authz;
DROP FUNCTION public.network_eligible_providers(uuid), public.network_mark_transferred(uuid);
DROP POLICY users_net_own ON users;
DELETE FROM schema_migrations WHERE name='039_network_support.sql';
