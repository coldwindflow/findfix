"use strict";
const { Client } = require("pg");
const { config } = require("../server/config");
async function grant() {
  config();
  config({ ...process.env, DATABASE_URL: process.env.MIGRATION_DATABASE_URL });
  const app = new URL(process.env.DATABASE_URL);
  if (app.username !== "findfix_app")
    throw new Error("Expected findfix_app role");
  const password = decodeURIComponent(app.password);
  if (!/^[a-zA-Z0-9_-]{24,128}$/.test(password))
    throw new Error("Use a generated local app password");
  const db = new Client({
    connectionString: process.env.MIGRATION_DATABASE_URL,
  });
  await db.connect();
  try {
    await db.query("BEGIN");
    const exists = await db.query(
      "SELECT 1 FROM pg_roles WHERE rolname='findfix_app'",
    );
    if (!exists.rowCount)
      await db.query(
        `CREATE ROLE findfix_app LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`,
      );
    else
      await db.query(
        `ALTER ROLE findfix_app LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`,
      );
    await db.query("GRANT USAGE ON SCHEMA public TO findfix_app");
    await db.query(
      "GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO findfix_app",
    );
    await db.query("REVOKE ALL ON schema_migrations FROM findfix_app");
    await db.query("REVOKE UPDATE,DELETE ON audit_log,outbox FROM findfix_app");
    await db.query("REVOKE UPDATE ON tenants FROM findfix_app");
    // Hardening that applies only when the table exists, so a restore of a backup taken before a migration can still be verified.
    const hardening = [
      ["geo_areas", "REVOKE INSERT,UPDATE,DELETE ON geo_areas FROM findfix_app"], // SYS-02: national area master is read-only reference data
      ["tenant_channels", "REVOKE INSERT,UPDATE,DELETE ON tenant_channels FROM findfix_app"], // DOC-002-F1: only the platform activates channels
      ["waitlist_switch_history", "REVOKE INSERT,UPDATE,DELETE ON waitlist_switch_history FROM findfix_app"],
      ["notification_attempts", "REVOKE UPDATE,DELETE ON notification_attempts,notification_sandbox FROM findfix_app"], // append-only delivery evidence
      ["notifications", "REVOKE UPDATE,DELETE ON notifications FROM findfix_app"],
      ["notifications", "GRANT UPDATE(status,status_reason,attempts,next_attempt_at,provider,provider_ref,sent_at,delivered_at,read_at,updated_at) ON notifications TO findfix_app"],
      ["documents", "REVOKE DELETE ON documents FROM findfix_app"], // financial records are never deleted
      ["payments", "REVOKE UPDATE,DELETE ON payments,document_events FROM findfix_app"],
      ["job_costs", "REVOKE UPDATE,DELETE ON job_costs,compensation_records FROM findfix_app"], // corrections are reversal rows
      ["merchant_credit_ledger", "REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON merchant_credit_pilots,merchant_credit_accounts,merchant_credit_ledger FROM findfix_app"],
      ["warranties", "REVOKE DELETE ON warranties,warranty_requests FROM findfix_app"],
      ["warranty_events", "REVOKE UPDATE,DELETE ON warranty_events FROM findfix_app"],
      ["service_schedules", "REVOKE DELETE ON service_schedules FROM findfix_app"],
      // M03: platform administration and billing history are append-only for the runtime role; platform admins are managed outside the API.
      ["platform_admins", "REVOKE INSERT,UPDATE,DELETE ON platform_admins FROM findfix_app"],
      ["platform_audit", "REVOKE UPDATE,DELETE ON platform_audit FROM findfix_app"],
      ["subscription_events", "REVOKE UPDATE,DELETE ON subscription_events FROM findfix_app"],
      ["billing_invoices", "REVOKE DELETE ON billing_invoices FROM findfix_app"],
      ["platform_settings", "REVOKE INSERT,DELETE ON platform_settings FROM findfix_app"],
      ["plans", "REVOKE DELETE ON plans FROM findfix_app"],
      // M03 Phase F: stock history is append-only; purchases and balances are never deleted.
      ["stock_movements", "REVOKE UPDATE,DELETE ON stock_movements FROM findfix_app"],
      ["stock_balances", "REVOKE DELETE ON stock_balances FROM findfix_app"],
      ["purchases", "REVOKE DELETE ON purchases,purchase_lines FROM findfix_app"],
      ["subscriptions", "REVOKE DELETE ON subscriptions FROM findfix_app"],
      // M04: SLA evidence, escalations and billing statements are append-only; agreements are never deleted.
      ["sla_escalations", "REVOKE UPDATE,DELETE ON sla_escalations,billing_statements,billing_statement_lines FROM findfix_app"],
      ["sla_breaches", "REVOKE DELETE ON sla_breaches,service_agreements,agreement_templates FROM findfix_app"],
      ["membership_events", "REVOKE UPDATE,DELETE ON membership_events FROM findfix_app"],
      ["technician_certifications", "REVOKE DELETE ON technician_certifications FROM findfix_app"],
      // M04 network: histories are append-only; shared network rows are never deleted by the runtime role.
      ["provider_events", "REVOKE UPDATE,DELETE ON provider_events,provider_quality_events,responsibility_snapshots,network_disclosures,job_lineage FROM findfix_app"],
      ["cdp_audit", "REVOKE UPDATE,DELETE ON cdp_audit,cdp_consents,attribution_events FROM findfix_app"],
      ["cdp_profiles", "REVOKE DELETE ON cdp_profiles,cdp_links,cdp_match_candidates,cdp_requests,cdp_suppressions,cdp_projection_grants,crm_imports FROM findfix_app"],
      ["worker_runs", "REVOKE UPDATE,DELETE ON worker_runs FROM findfix_app"],
      ["representative_activity", "REVOKE UPDATE,DELETE ON representative_activity FROM findfix_app"],
      ["conversions", "REVOKE UPDATE,DELETE ON acquisition_attribution_events,reward_eligibility,conversions FROM findfix_app"],
      ["webhook_events", "REVOKE UPDATE,DELETE ON webhook_events FROM findfix_app"],
      ["waitlist_consents", "REVOKE UPDATE,DELETE ON waitlist_consents,waitlist_events FROM findfix_app"],
      ["campaigns", "REVOKE DELETE ON campaigns,campaign_recipients,acquisition_attributions,reward_policies,corporate_requests,work_alerts FROM findfix_app"],
      ["claims", "REVOKE DELETE ON claims,claim_evidence,claim_responses,claim_investigations,claim_resolutions,claim_appeals,claim_events,reviews FROM findfix_app"],
      ["claim_events", "REVOKE UPDATE ON claim_events,claim_evidence,claim_responses,claim_resolutions FROM findfix_app"],
      ["engagements", "REVOKE DELETE ON engagements,engagement_awards,job_transfers,transfer_offers,service_requests,provider_quotations,provider_profiles,provider_suspensions,provider_qualifications,provider_commitments FROM findfix_app"],
    ];
    for (const signature of ["platform_actor()", "platform_role()", "platform_set_tenant_status(uuid,text,text)", "platform_set_tax_approval(uuid,boolean,text)", "platform_set_channel(uuid,text,boolean,text)", "platform_tenant_stats()", "platform_tenant_usage(uuid)", "platform_notification_stats()", "storefront_public(text)", "storefront_logo(text)", "storefront_signup_target(text)", "storefront_open(uuid)", "platform_read_tenant_audit(uuid,integer)"])
      if ((await db.query("SELECT to_regprocedure($1) AS p", ["public." + signature])).rows[0].p) await db.query("GRANT EXECUTE ON FUNCTION public." + signature + " TO findfix_app");
    for (const [table, sql] of hardening)
      if ((await db.query("SELECT to_regclass($1) AS t", ["public." + table])).rows[0].t) await db.query(sql);
    // Tax-document approval stands in for accounting/legal sign-off: only the platform may set it, never the tenant's runtime role.
    const cols = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='finance_settings'")).rows.map((r) => r.column_name);
    if (cols.includes("tax_documents_approved")) {
      const allowed = cols.filter((c) => c !== "tax_documents_approved").map((c) => '"' + c + '"').join(",");
      await db.query("REVOKE INSERT,UPDATE ON finance_settings FROM findfix_app");
      await db.query("GRANT INSERT(" + allowed + "),UPDATE(" + allowed + ") ON finance_settings TO findfix_app");
    }
    if ((await db.query("SELECT to_regclass('public.billing_number_seq') AS s")).rows[0].s) await db.query("GRANT USAGE ON SEQUENCE billing_number_seq TO findfix_app");
    // The public tracking projection is the only thing a link can read.
    if ((await db.query("SELECT to_regprocedure('public.tracking_view(text)') AS p")).rows[0].p)
      await db.query("GRANT EXECUTE ON FUNCTION public.tracking_view(text) TO findfix_app");
    await db.query(
      "GRANT UPDATE(name,timezone,buffer_min,step_min,version,scheduled_enabled,urgent_enabled,zone_filter,published_days_only) ON tenants TO findfix_app",
    );
    // FF-V5-03 (067): shop booking settings, granted only where the schema has them (grants tolerate an older schema).
    if ((await db.query("SELECT count(*)::int n FROM information_schema.columns WHERE table_schema='public' AND table_name='tenants' AND column_name IN ('dispatch_mode','request_response_hours')")).rows[0].n === 2)
      await db.query("GRANT UPDATE(dispatch_mode,request_response_hours) ON tenants TO findfix_app");
    await db.query("REVOKE CREATE ON SCHEMA public FROM PUBLIC");
    const key = process.env.CONTEXT_SIGNING_KEY;
    if (!/^[a-f0-9]{64}$/.test(key || ""))
      throw new Error(
        "CONTEXT_SIGNING_KEY must be generated before provisioning",
      );
    await db.query(
      "INSERT INTO authz.context_key(singleton,secret) VALUES(true,decode($1,'hex')) ON CONFLICT(singleton) DO UPDATE SET secret=EXCLUDED.secret",
      [key],
    );
    await db.query(
      "GRANT EXECUTE ON FUNCTION public.authenticated_tenant(),public.resource_available(uuid,timestamptz,timestamptz,uuid) TO findfix_app",
    );
    await db.query("REVOKE ALL ON SCHEMA authz FROM findfix_app");
    await db.query("REVOKE ALL ON authz.context_key FROM findfix_app");
    await db.query(
      "GRANT EXECUTE ON FUNCTION public.request_context(),public.auth_subject(),public.context_role(),public.same_tenant_member(uuid) TO findfix_app",
    );
    await db.query(
      "GRANT EXECUTE ON FUNCTION public.lock_actor(),public.lock_invitation() TO findfix_app",
    );
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    await db.end();
  }
}
if (require.main === module)
  grant().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
module.exports = { grant };
