-- Validation fails atomically if a new basis is in use. Never rewrite payroll history.
ALTER TABLE public.compensation_records
 DROP CONSTRAINT compensation_records_basis_check,
 ADD CONSTRAINT compensation_records_basis_check CHECK (basis IN
 ('PER_JOB','HOURLY','SALARY_ALLOCATION','AGREED_AMOUNT','OTHER'));
DROP INDEX public.compensation_period;
DROP POLICY finance_branch ON public.document_events;
DROP POLICY finance_branch ON public.payments;
DROP POLICY finance_branch ON public.documents;
DROP POLICY expense_branch ON public.compensation_records;
DROP POLICY expense_branch ON public.job_costs;
DROP POLICY movement_branch ON public.stock_movements;
DROP POLICY owner_scope_changes ON public.membership_branches;
DROP POLICY owner_scope_updates ON public.membership_branches;
DROP POLICY owner_scope_inserts ON public.membership_branches;
DELETE FROM schema_migrations WHERE name='074_compensation_bases.sql';
