-- Manual expense classifications only. No rates, automatic deductions or transfers.
ALTER TABLE public.compensation_records
 DROP CONSTRAINT compensation_records_basis_check,
 ADD CONSTRAINT compensation_records_basis_check CHECK (basis IN
 ('PER_JOB','HOURLY','SALARY_ALLOCATION','AGREED_AMOUNT','OTHER','DAILY','COMMISSION','OVERTIME'));
CREATE INDEX compensation_period ON public.compensation_records(tenant_id,incurred_on,technician_id);

-- Keep the 024 tenant/role policies. A restricted administrator can only see expenses
-- carried by jobs in their branches. Unallocated expenses stay at tenant level.
-- Inventory posts derived costs as findfix_authz. Scope the originating movement
-- under the caller before that trigger runs, without extending the helper's grants.
CREATE POLICY movement_branch ON public.stock_movements AS RESTRICTIVE TO findfix_app USING (
 job_id IS NULL OR public.context_role() NOT IN ('admin','dispatcher') OR NOT EXISTS (
   SELECT 1 FROM public.membership_branches b WHERE b.tenant_id=stock_movements.tenant_id AND b.user_id=(public.request_context()->>'user')::uuid
 ) OR EXISTS (
   SELECT 1 FROM public.jobs j JOIN public.membership_branches b ON b.tenant_id=j.tenant_id AND b.branch_id=j.branch_id
   WHERE j.tenant_id=stock_movements.tenant_id AND j.id=stock_movements.job_id AND b.user_id=(public.request_context()->>'user')::uuid
 ));
CREATE POLICY expense_branch ON public.job_costs AS RESTRICTIVE TO findfix_app USING (
 public.context_role()<>'admin' OR NOT EXISTS (
   SELECT 1 FROM public.membership_branches b WHERE b.tenant_id=job_costs.tenant_id AND b.user_id=(public.request_context()->>'user')::uuid
 ) OR EXISTS (
   SELECT 1 FROM public.jobs j JOIN public.membership_branches b ON b.tenant_id=j.tenant_id AND b.branch_id=j.branch_id
   WHERE j.tenant_id=job_costs.tenant_id AND j.id=job_costs.job_id AND b.user_id=(public.request_context()->>'user')::uuid
 ));
CREATE POLICY expense_branch ON public.compensation_records AS RESTRICTIVE USING (
 public.context_role()<>'admin' OR NOT EXISTS (
   SELECT 1 FROM public.membership_branches b WHERE b.tenant_id=compensation_records.tenant_id AND b.user_id=(public.request_context()->>'user')::uuid
 ) OR EXISTS (
   SELECT 1 FROM public.jobs j JOIN public.membership_branches b ON b.tenant_id=j.tenant_id AND b.branch_id=j.branch_id
   WHERE j.tenant_id=compensation_records.tenant_id AND j.id=compensation_records.job_id AND b.user_id=(public.request_context()->>'user')::uuid
 ));
-- Branch assignments are owner-managed. A restricted admin must not remove their own scope.
CREATE POLICY owner_scope_changes ON public.membership_branches AS RESTRICTIVE FOR DELETE USING (public.context_role()='owner');
CREATE POLICY owner_scope_updates ON public.membership_branches AS RESTRICTIVE FOR UPDATE USING (public.context_role()='owner');
CREATE POLICY owner_scope_inserts ON public.membership_branches AS RESTRICTIVE FOR INSERT WITH CHECK (public.context_role()='owner');

-- Apply the same job boundary to the CRM document panel, receivables, PDFs and payments.
-- Unattached quotations have no branch and are visible to their issuer within a restricted membership.
CREATE POLICY finance_branch ON public.documents AS RESTRICTIVE TO findfix_app USING (
 public.context_role() NOT IN ('admin','dispatcher') OR NOT EXISTS (
   SELECT 1 FROM public.membership_branches b WHERE b.tenant_id=documents.tenant_id AND b.user_id=(public.request_context()->>'user')::uuid
 ) OR (kind='QUOTATION' AND job_id IS NULL AND issued_by=(public.request_context()->>'user')::uuid)
 OR EXISTS (
   SELECT 1 FROM public.jobs j JOIN public.membership_branches b ON b.tenant_id=j.tenant_id AND b.branch_id=j.branch_id
   WHERE j.tenant_id=documents.tenant_id AND j.id=documents.job_id AND b.user_id=(public.request_context()->>'user')::uuid
 ));
CREATE POLICY finance_branch ON public.payments AS RESTRICTIVE TO findfix_app USING (
 public.context_role() NOT IN ('admin','dispatcher') OR EXISTS (
   SELECT 1 FROM public.documents d WHERE d.tenant_id=payments.tenant_id AND d.id=payments.invoice_id
 ));
CREATE POLICY finance_branch ON public.document_events AS RESTRICTIVE TO findfix_app USING (
 public.context_role() NOT IN ('admin','dispatcher') OR EXISTS (
   SELECT 1 FROM public.documents d WHERE d.tenant_id=document_events.tenant_id AND d.id=document_events.document_id
 ));
