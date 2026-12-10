"use strict";
// Each installed migration after 019 must roll back in reverse order and reapply.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { migrate } = require("../../scripts/migrate");

async function assertBookingLifecycleSchema(db, installed) {
  const policies = [
    "booking_expiry_audit", "booking_expiry_recipient", "booking_lifecycle_history_append",
    "booking_lifecycle_history_read", "booking_lifecycle_lineage",
  ];
  const { rows: [objects] } = await db.query(`SELECT
    EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.jobs'::regclass AND tgname='booking_project_decision'
      AND tgfoid=to_regprocedure('public.booking_project_decision()') AND tgenabled='O') AS trigger,
    to_regclass('public.jobs_request_expiration') IS NOT NULL AS expiration_index,
    ARRAY(SELECT policyname::text FROM pg_policies WHERE schemaname='public' AND policyname=ANY($1)
      ORDER BY policyname) AS policies,
    has_table_privilege('findfix_authz','public.job_lineage','SELECT') AS lineage_reader,
    has_table_privilege('findfix_authz','public.responsibility_snapshots','SELECT') AS snapshot_reader,
    has_table_privilege('findfix_authz','public.responsibility_snapshots','INSERT') AS snapshot_writer`, [policies]);
  assert.deepEqual(objects, {
    trigger: installed, expiration_index: installed, policies: installed ? policies : [],
    lineage_reader: installed, snapshot_reader: installed, snapshot_writer: installed,
  });
  const { rows: functions } = await db.query(`SELECT p.proname::text AS name, p.prosecdef AS definer,
    pg_get_userbyid(p.proowner) AS owner, has_function_privilege('findfix_app',p.oid,'EXECUTE') AS runtime_execute
    FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
      AND p.oid IN (to_regprocedure('public.booking_project_decision()'),to_regprocedure('public.booking_project_marketplace(public.jobs)'))
    ORDER BY p.proname`);
  assert.deepEqual(functions, installed ? [
    { name: "booking_project_decision", definer: true, owner: "findfix_authz", runtime_execute: false },
    { name: "booking_project_marketplace", definer: false, owner: "findfix_authz", runtime_execute: false },
  ] : []);
}

test("installed migrations roll back to 019 in reverse order and reapply cleanly", async () => {
  const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL);
  const name = `findfix_test_${crypto.randomBytes(8).toString("hex")}`;
  const admin = new Client({ connectionString: ownerUrl.href });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  ownerUrl.pathname = "/" + name;
  const db = new Client({ connectionString: ownerUrl.href });
  const live = path.resolve("migrations");
  const down = (name) => fs.readFileSync(path.join(live, "rollback", name.replace(/\.sql$/, ".down.sql")), "utf8");
  const exists = async (t) => (await db.query("SELECT to_regclass($1) AS t", [t])).rows[0].t !== null;
  try {
    await migrate(ownerUrl.href, live);
    await db.connect();
    const installedMigrations = async () => (await db.query('SELECT name,checksum FROM schema_migrations ORDER BY name COLLATE "C" DESC')).rows;
    const installed = await installedMigrations();
    const bookingLifecycle = "069_booking_request_lifecycle.sql";
    assert.ok(installed.some(({ name }) => name === bookingLifecycle));
    await assertBookingLifecycleSchema(db, true);
    const tables = { "067": ["marketplace_publication_consents"], "066": ["storefront_posts"], "065": [], "064": [], "063": ["geo_areas"], "062": [], "061": [], "060": [], "059": [], "058": [], "057": [], "056": [], "055": ["service_comparison_groups", "marketplace_service_attributes"], "054": ["marketplace_services", "consumer_favorites"], "053": ["waitlist_switch_history","waitlist_challenges"], "052": ["public_portfolio_images"], "051": ["public_profiles", "profile_reports", "public_portfolio_items", "profile_moderation_events"], "050": ["founding_programs", "founding_applications", "founding_members", "founding_entitlement_history"], "049": ["policy_versions", "policy_events", "terms_consents", "usage_events", "promotion_redemptions"], "048": ["waitlist_entries", "waitlist_consents", "privacy_notices", "platform_admin_scopes"], "047": ["migration_batches", "migration_rows", "migrated_history"], "046": ["webhook_endpoints", "webhook_events", "otp_challenges"], "045": ["campaigns", "conversions", "reward_eligibility", "acquisition_attributions"], "044": ["corporate_requests", "representative_sites", "representative_activity"], "043": ["worker_runs", "work_alerts", "automation_settings"], "042": ["cdp_profiles", "cdp_consents", "attribution_events", "crm_imports"], "041": ["claims", "claim_resolutions", "reviews"], "040": [], "039": [], "038": ["engagements", "job_transfers", "responsibility_snapshots", "job_lineage", "provider_commitments"], "037": ["provider_profiles", "network_sessions", "provider_suspensions", "service_categories"], "036": ["skills", "technician_certifications", "teams", "membership_events"], "035": ["service_agreements", "agreement_prices", "sla_breaches", "billing_statements", "customer_representatives"], "034": [], "033": ["plan_change_requests"], "032": [], "031": ["inventory_items", "inventory_locations", "stock_balances", "stock_movements", "purchases", "purchase_lines", "suppliers"], "030": ["leave_requests", "holidays", "branch_services", "branch_regions", "membership_branches"], "029": ["tenant_assets", "tenant_branding", "storefront_settings", "storefront_services", "tenant_domains"], "028": ["plans", "subscriptions", "platform_admins", "platform_audit", "billing_invoices", "support_grants"], "027": [], "026": ["service_schedules", "service_recurrence_rules"], "025": ["warranties", "warranty_requests", "warranty_events", "warranty_policies"], "024": ["job_costs", "compensation_records"], "023": ["documents", "payments", "document_events", "document_sequences", "finance_settings"], "022": ["tracking_links"], "021": ["notifications", "notification_attempts", "notification_sandbox", "notification_templates", "notification_channel_settings", "contact_preferences"], "020": ["tenant_channels"] };
    for (const t of Object.values(tables).flat()) assert.ok(await exists(t), `${t} exists after migrating`);
    for (const { name } of installed.filter(({ name }) => name >= "020_")) {
      await db.query(down(name));
      for (const t of tables[name.slice(0, 3)] ?? []) assert.equal(await exists(t), false, `${t} dropped by rollback ${name}`);
      assert.equal((await db.query("SELECT 1 FROM schema_migrations WHERE name=$1", [name])).rowCount, 0, `rollback ${name} forgets the migration`);
      if (name === bookingLifecycle) await assertBookingLifecycleSchema(db, false);
    }
    assert.deepEqual((await db.query("SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1")).rows, [{ name: "019_quote_after_hours.sql" }]);
    for (const [table, column] of [["jobs", "request_status"], ["jobs", "intake_channel"], ["tenants", "dispatch_mode"], ["allocations", "overlap_override"], ["public_profiles", "publish_basis"], ["marketplace_services", "tags"], ["storefront_settings", "username"], ["tenant_branding", "cover_asset_id"], ["finance_settings", "signatory_name"], ["finance_settings", "signature_asset_id"], ["finance_settings", "sign_documents"], ["tenant_assets", "revoked_at"], ["jobs", "rebook_of"], ["jobs", "legacy_source"], ["finance_settings", "quote_follow_up_days"], ["finance_settings", "tax_documents_approved"], ["documents", "credit_reason"]])
      assert.equal((await db.query("SELECT 1 FROM information_schema.columns WHERE table_name=$1 AND column_name=$2", [table, column])).rowCount, 0, `${table}.${column} removed`);
    assert.match((await db.query("SELECT pg_get_functiondef('public.authenticated_tenant()'::regprocedure) d")).rows[0].d, /scope'<>'offer-expiry'/, "authenticated_tenant is restored to the M01 definition");
    await migrate(ownerUrl.href, live);
    for (const t of Object.values(tables).flat()) assert.ok(await exists(t), `${t} exists after rolling forward again`);
    assert.deepEqual(await installedMigrations(), installed);
    assert.equal(installed.length, fs.readdirSync(live).filter((f) => f.endsWith(".sql")).length);
    await assertBookingLifecycleSchema(db, true);
  } finally {
    await db.end().catch(() => {});
    if (/^findfix_test_[0-9a-f]{16}$/.test(name)) await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    await admin.end();
  }
});

test("a backup taken before the M02 migrations still restores and verifies (grants tolerate an older schema)", async () => {
  const { grant } = require("../../scripts/grant-app");
  const { backup } = require("../../scripts/backup");
  const os = require("node:os");
  const owner0 = new URL(process.env.MIGRATION_DATABASE_URL), app0 = new URL(process.env.DATABASE_URL);
  const name = `findfix_test_${crypto.randomBytes(8).toString("hex")}`;
  const admin = new Client({ connectionString: owner0.href });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  const ownerUrl = new URL(owner0.href), appUrl = new URL(app0.href);
  ownerUrl.pathname = appUrl.pathname = "/" + name;
  const old = fs.mkdtempSync(path.join(os.tmpdir(), "ff-old-"));
  for (const f of fs.readdirSync(path.resolve("migrations")).filter((n) => n.endsWith(".sql") && n < "020")) fs.copyFileSync(path.join("migrations", f), path.join(old, f));
  const saved = { d: process.env.DATABASE_URL, m: process.env.MIGRATION_DATABASE_URL };
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "ff-backup-"));
  try {
    await migrate(ownerUrl.href, old);
    process.env.DATABASE_URL = appUrl.href;
    process.env.MIGRATION_DATABASE_URL = ownerUrl.href;
    await grant();
    const { manifest } = await backup({ ownerUrl: ownerUrl.href, appUrl: appUrl.href, outDir: out });
    assert.ok(manifest, "backup verified by a disposable restore at schema 019");
  } finally {
    process.env.DATABASE_URL = saved.d;
    process.env.MIGRATION_DATABASE_URL = saved.m;
    fs.rmSync(out, { recursive: true, force: true });
    fs.rmSync(old, { recursive: true, force: true });
    if (/^findfix_test_[0-9a-f]{16}$/.test(name)) await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    await admin.end();
  }
});
