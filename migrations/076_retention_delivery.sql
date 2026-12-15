-- A signed notification worker must resolve the same pinned terms and founding
-- benefits as the originating shop. Otherwise a managed shop appears unmanaged.
CREATE POLICY notify_subscription ON public.subscriptions FOR SELECT TO findfix_app
 USING (tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='system'
   AND public.request_context()->>'scope'='notify');
CREATE POLICY notify_plan ON public.plans FOR SELECT TO findfix_app
 USING (public.request_context()->>'kind'='system' AND public.request_context()->>'scope'='notify'
   AND id IN (SELECT plan_id FROM public.subscriptions WHERE tenant_id=public.authenticated_tenant()));
