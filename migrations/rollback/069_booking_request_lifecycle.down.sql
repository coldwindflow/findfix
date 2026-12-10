-- Remove the lifecycle enforcement. Reconciled booking history is retained.
DROP TRIGGER booking_project_decision ON public.jobs;
DROP FUNCTION public.booking_project_decision();
DROP FUNCTION public.booking_project_marketplace(public.jobs);
DROP POLICY booking_lifecycle_lineage ON public.job_lineage;
DROP POLICY booking_lifecycle_history_read ON public.responsibility_snapshots;
DROP POLICY booking_lifecycle_history_append ON public.responsibility_snapshots;
DROP POLICY booking_expiry_audit ON public.audit_log;
DROP POLICY booking_expiry_recipient ON public.customers;
REVOKE SELECT ON public.job_lineage,public.responsibility_snapshots FROM findfix_authz;
REVOKE INSERT ON public.responsibility_snapshots FROM findfix_authz;
DROP INDEX public.jobs_request_expiration;
DELETE FROM public.schema_migrations WHERE name='069_booking_request_lifecycle.sql';
