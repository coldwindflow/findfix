-- Rollback for 028. Destroys plans, subscriptions, billing and platform audit/admin data: take a verified backup first.
DROP FUNCTION public.platform_read_tenant_audit(uuid,integer), public.platform_tenant_usage(uuid), public.platform_notification_stats(), public.platform_tenant_stats(),
  public.platform_set_channel(uuid,text,boolean,text), public.platform_set_tax_approval(uuid,boolean,text),
  public.platform_set_tenant_status(uuid,text,text), public.platform_record(uuid,text,uuid,jsonb);
DROP POLICY platform_read_tenants ON tenants;
DROP POLICY platform_helper_status ON tenants;
DROP POLICY platform_login_read ON users;
DROP POLICY platform_helper ON technicians;
DROP POLICY platform_helper ON branches;
DROP POLICY platform_helper ON notifications;
DROP POLICY platform_helper ON audit_log;
DROP POLICY platform_helper ON tenant_channels;
DROP POLICY platform_helper ON finance_settings;
DROP POLICY platform_helper ON work_evidence;
REVOKE SELECT(tenant_id,photo) ON work_evidence FROM findfix_authz;
DROP TABLE support_grants, billing_invoices, subscription_events, subscriptions, plans, platform_settings, platform_audit, platform_sessions, platform_admins;
DROP FUNCTION public.platform_role(), public.platform_actor();
DROP FUNCTION billing_invoices_guard();
DROP SEQUENCE IF EXISTS billing_number_seq;
REVOKE UPDATE(status) ON tenants FROM findfix_authz;
REVOKE SELECT ON technicians,branches,notifications,audit_log FROM findfix_authz;
REVOKE SELECT(tenant_id,created_at) ON jobs FROM findfix_authz;
REVOKE SELECT,INSERT,UPDATE ON tenant_channels FROM findfix_authz;
REVOKE SELECT,UPDATE(tax_documents_approved),INSERT(tenant_id) ON finance_settings FROM findfix_authz;
DELETE FROM schema_migrations WHERE name='028_platform_subscriptions.sql';
