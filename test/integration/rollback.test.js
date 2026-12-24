"use strict";
// Each installed migration after 019 must roll back in reverse order and reapply.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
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
  const baseline = fs.mkdtempSync(path.join(os.tmpdir(), "ff-schema-067-"));
  const baselineFiles = fs.readdirSync(live).filter((file) => file.endsWith(".sql") && file < "068_");
  const catalogue = "068_service_catalog.sql", bookingLifecycle = "069_booking_request_lifecycle.sql", bookingSeries = "070_booking_series.sql";
  const marketplaceSeries = "071_marketplace_booking_series.sql";
  const dispatch = "072_partner_dispatch.sql";
  const down = (name) => fs.readFileSync(path.join(live, "rollback", name.replace(/\.sql$/, ".down.sql")), "utf8");
  const exists = async (t) => (await db.query("SELECT to_regclass($1) AS t", [t])).rows[0].t !== null;
  try {
    for (const file of baselineFiles) fs.copyFileSync(path.join(live, file), path.join(baseline, file));
    await migrate(ownerUrl.href, baseline);
    await db.connect();
    const installedMigrations = async () => (await db.query('SELECT name,checksum FROM schema_migrations ORDER BY name COLLATE "C" DESC')).rows;
    assert.equal((await installedMigrations())[0].name, "067_booking_requests.sql");
    const { rows: original } = await db.query(`INSERT INTO service_categories(code,name,active)
      VALUES ('aircon','Existing air conditioning',false),('legacy-plumbing','Existing plumbing',true)
      RETURNING id,code,name,active,created_at`);
    const ids = original.map((c) => c.id);
    const originalCategories = async () => (await db.query("SELECT id,code,name,active,created_at FROM service_categories WHERE id=ANY($1) ORDER BY code", [ids])).rows;
    const appUrl = new URL(process.env.DATABASE_URL);
    appUrl.pathname = ownerUrl.pathname;
    const { manifest } = await require("../../scripts/backup").backup({ ownerUrl: ownerUrl.href, appUrl: appUrl.href, outDir: baseline });
    assert.ok(manifest.verification.ok, "a separate restore of the 067 backup is verified before upgrading");
    assert.equal(manifest.tables.service_categories.rows, 2);
    await migrate(ownerUrl.href, live);
    const installed = await installedMigrations();
    const compensation = "074_compensation_bases.sql";
    assert.deepEqual(installed.slice(0, 11).map((row) => row.name), ["077_marketplace_single_cancel.sql", "076_retention_delivery.sql", "075_own_project.sql", compensation, "073_merchant_credit.sql", dispatch, marketplaceSeries, bookingSeries, bookingLifecycle, catalogue, "067_booking_requests.sql"]);
    const checkPayroll = async enabled => {
      const { rows: [r] } = await db.query("SELECT pg_get_constraintdef(oid) AS def, to_regclass('public.compensation_period') IS NOT NULL AS indexed FROM pg_constraint WHERE conrelid='public.compensation_records'::regclass AND conname='compensation_records_basis_check'");
      assert.equal(r.indexed, enabled);
      for (const basis of ["DAILY", "COMMISSION", "OVERTIME"]) assert.equal(r.def.includes(basis), enabled);
      for (const basis of ["PER_JOB", "HOURLY", "SALARY_ALLOCATION", "AGREED_AMOUNT", "OTHER"]) assert.ok(r.def.includes(basis));
    };
    await checkPayroll(true);
    assert.deepEqual(await originalCategories(), original);
    const seeded = async () => (await db.query("SELECT category_id FROM authz.service_catalog_068_insertions ORDER BY category_id")).rows.map((r) => r.category_id);
    const insertedIds = await seeded();
    assert.equal(insertedIds.length, 16);
    assert.ok(ids.every((id) => !insertedIds.includes(id)));
    assert.equal((await db.query("SELECT has_table_privilege('findfix_app','authz.service_catalog_068_insertions','INSERT,UPDATE,DELETE') AS write")).rows[0].write, false);
    await assertBookingLifecycleSchema(db, true);
    const tables = { "067": ["marketplace_publication_consents"], "066": ["storefront_posts"], "065": [], "064": [], "063": ["geo_areas"], "062": [], "061": [], "060": [], "059": [], "058": [], "057": [], "056": [], "055": ["service_comparison_groups", "marketplace_service_attributes"], "054": ["marketplace_services", "consumer_favorites"], "053": ["waitlist_switch_history","waitlist_challenges"], "052": ["public_portfolio_images"], "051": ["public_profiles", "profile_reports", "public_portfolio_items", "profile_moderation_events"], "050": ["founding_programs", "founding_applications", "founding_members", "founding_entitlement_history"], "049": ["policy_versions", "policy_events", "terms_consents", "usage_events", "promotion_redemptions"], "048": ["waitlist_entries", "waitlist_consents", "privacy_notices", "platform_admin_scopes"], "047": ["migration_batches", "migration_rows", "migrated_history"], "046": ["webhook_endpoints", "webhook_events", "otp_challenges"], "045": ["campaigns", "conversions", "reward_eligibility", "acquisition_attributions"], "044": ["corporate_requests", "representative_sites", "representative_activity"], "043": ["worker_runs", "work_alerts", "automation_settings"], "042": ["cdp_profiles", "cdp_consents", "attribution_events", "crm_imports"], "041": ["claims", "claim_resolutions", "reviews"], "040": [], "039": [], "038": ["engagements", "job_transfers", "responsibility_snapshots", "job_lineage", "provider_commitments"], "037": ["provider_profiles", "network_sessions", "provider_suspensions", "service_categories"], "036": ["skills", "technician_certifications", "teams", "membership_events"], "035": ["service_agreements", "agreement_prices", "sla_breaches", "billing_statements", "customer_representatives"], "034": [], "033": ["plan_change_requests"], "032": [], "031": ["inventory_items", "inventory_locations", "stock_balances", "stock_movements", "purchases", "purchase_lines", "suppliers"], "030": ["leave_requests", "holidays", "branch_services", "branch_regions", "membership_branches"], "029": ["tenant_assets", "tenant_branding", "storefront_settings", "storefront_services", "tenant_domains"], "028": ["plans", "subscriptions", "platform_admins", "platform_audit", "billing_invoices", "support_grants"], "027": [], "026": ["service_schedules", "service_recurrence_rules"], "025": ["warranties", "warranty_requests", "warranty_events", "warranty_policies"], "024": ["job_costs", "compensation_records"], "023": ["documents", "payments", "document_events", "document_sequences", "finance_settings"], "022": ["tracking_links"], "021": ["notifications", "notification_attempts", "notification_sandbox", "notification_templates", "notification_channel_settings", "contact_preferences"], "020": ["tenant_channels"] };
    tables["070"] = ["booking_series", "booking_series_reschedules"];
    tables["073"] = ["merchant_credit_pilots", "merchant_credit_accounts", "merchant_credit_ledger", "authz.synthetic_credit_tenants"];
    for (const t of Object.values(tables).flat()) assert.ok(await exists(t), `${t} exists after migrating`);
    for (const { name } of installed.filter(({ name }) => name >= "020_")) {
      if (name === catalogue) {
        await db.query("INSERT INTO service_comparison_groups(code,name,category_id) VALUES('rollback-fixture','Synthetic category in use',$1)", [insertedIds[0]]);
        await assert.rejects(db.query(down(name)), { code: "23503" });
        assert.deepEqual(await seeded(), insertedIds);
        assert.deepEqual(await installedMigrations(), installed.filter(({ name }) => name <= catalogue));
        await db.query("DELETE FROM service_comparison_groups WHERE code='rollback-fixture'");
      }
      await db.query(down(name));
      if (name === "077_marketplace_single_cancel.sql") {
        assert.equal((await db.query("SELECT 1 FROM pg_trigger WHERE tgrelid='public.jobs'::regclass AND tgname='marketplace_single_confirmed_cancel'")).rowCount, 0);
        const original = fs.readFileSync(path.join(live, dispatch), "utf8").replace(/\r\n/g, "\n")
          .split("CREATE OR REPLACE FUNCTION public.marketplace_series_confirmed_change()")[1].split("AS $$")[1].split("$$;")[0];
        const { rows: [fn] } = await db.query(`SELECT prosrc, prosecdef, pg_get_userbyid(proowner) AS owner,
          has_function_privilege('findfix_app',oid,'EXECUTE') AS runtime_execute
          FROM pg_proc WHERE oid='public.marketplace_series_confirmed_change()'::regprocedure`);
        assert.deepEqual(fn, { prosrc: original, prosecdef: true, owner: "findfix_authz", runtime_execute: false });
      }
      if (name === "076_retention_delivery.sql") {
        assert.equal((await db.query("SELECT 1 FROM pg_policies WHERE schemaname='public' AND policyname IN ('notify_plan','notify_subscription')")).rowCount, 0);
      }
      if (name === "075_own_project.sql") {
        assert.equal((await db.query("SELECT to_regprocedure('public.own_project_guard()') AS fn")).rows[0].fn, null);
        assert.equal(await exists("public.own_project_agreement"), false);
      }
      if (name === compensation) await checkPayroll(false);
      for (const t of tables[name.slice(0, 3)] ?? []) assert.equal(await exists(t), false, `${t} dropped by rollback ${name}`);
      assert.equal((await db.query("SELECT 1 FROM schema_migrations WHERE name=$1", [name])).rowCount, 0, `rollback ${name} forgets the migration`);
      if (name === bookingLifecycle) await assertBookingLifecycleSchema(db, false);
      if (name === marketplaceSeries) {
        assert.equal((await db.query("SELECT 1 FROM information_schema.columns WHERE table_name='booking_series' AND column_name='source'")).rowCount, 0);
        assert.equal((await db.query("SELECT to_regprocedure('public.marketplace_series_visit_lineage()') fn")).rows[0].fn, null);
        assert.equal(await exists("public.marketplace_series_engagement_lookup"), false);
      }
      if (name === bookingSeries) {
        assert.equal((await db.query("SELECT 1 FROM information_schema.columns WHERE table_name='jobs' AND column_name IN ('booking_series_id','visit_number')")).rowCount, 0);
        assert.equal((await db.query("SELECT to_regprocedure('public.booking_series_visit_guard()') fn")).rows[0].fn, null);
      }
      if (name === catalogue) {
        assert.equal(await exists("authz.service_catalog_068_insertions"), false);
        assert.equal((await db.query("SELECT 1 FROM service_categories WHERE id=ANY($1)", [insertedIds])).rowCount, 0);
        assert.deepEqual(await originalCategories(), original, "recent categories created before 068 keep their IDs and data");
      }
    }
    assert.deepEqual((await db.query("SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1")).rows, [{ name: "019_quote_after_hours.sql" }]);
    for (const [table, column] of [["jobs", "request_status"], ["jobs", "intake_channel"], ["tenants", "dispatch_mode"], ["allocations", "overlap_override"], ["public_profiles", "publish_basis"], ["marketplace_services", "tags"], ["storefront_settings", "username"], ["tenant_branding", "cover_asset_id"], ["finance_settings", "signatory_name"], ["finance_settings", "signature_asset_id"], ["finance_settings", "sign_documents"], ["tenant_assets", "revoked_at"], ["jobs", "rebook_of"], ["jobs", "legacy_source"], ["finance_settings", "quote_follow_up_days"], ["finance_settings", "tax_documents_approved"], ["documents", "credit_reason"]])
      assert.equal((await db.query("SELECT 1 FROM information_schema.columns WHERE table_name=$1 AND column_name=$2", [table, column])).rowCount, 0, `${table}.${column} removed`);
    assert.match((await db.query("SELECT pg_get_functiondef('public.authenticated_tenant()'::regprocedure) d")).rows[0].d, /scope'<>'offer-expiry'/, "authenticated_tenant is restored to the M01 definition");
    await migrate(ownerUrl.href, live);
    for (const t of Object.values(tables).flat()) assert.ok(await exists(t), `${t} exists after rolling forward again`);
    assert.deepEqual(await installedMigrations(), installed);
    await checkPayroll(true);
    assert.equal(installed.length, fs.readdirSync(live).filter((f) => f.endsWith(".sql")).length);
    assert.equal((await seeded()).length, 18);
    await assertBookingLifecycleSchema(db, true);
  } finally {
    await db.end().catch(() => {});
    if (/^findfix_test_[0-9a-f]{16}$/.test(name)) await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    await admin.end();
    for (const file of fs.readdirSync(baseline)) fs.unlinkSync(path.join(baseline, file));
    fs.rmdirSync(baseline);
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
