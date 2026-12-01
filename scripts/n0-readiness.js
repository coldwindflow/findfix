"use strict";
// N0 release readiness report (read-only): validates the environment the way the N0 edge will, then reads the database state that gates collection.
// Prints booleans and versions only; never a secret, contact or code. Exit code 1 while any TECHNICAL check fails. Approval items are listed separately: they need the Founder, not code.
const { Client } = require("pg");
const { n0Config } = require("../server/n0-config");
const { describe } = require("../server/otp-email");
const rows = [];
const check = (group, name, ok, detail = "") => rows.push({ group, name, ok, detail });
(async () => {
  let cfg = null;
  try { cfg = n0Config(); check("config", "N0 configuration valid (origin, proxy, database role, keys)", true); } catch (e) { check("config", "N0 configuration valid", false, e.message); }
  const otp = describe(process.env);
  check("otp", "OTP delivery configured and confirmed", otp.ready, otp.ready ? otp.mode : otp.problems.join("; "));
  if (cfg) {
    // The runtime role (findfix_app) cannot read gate tables outside a signed context, so the operator check reads with the owner role (MIGRATION_DATABASE_URL) when present.
    const app = new Client({ connectionString: process.env.DATABASE_URL });
    const c = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL });
    try {
      await app.connect(); await c.connect();
      const q = async (sql) => (await c.query(sql)).rows;
      check("database", "migration 056 (applicant types) applied", (await q("SELECT 1 FROM schema_migrations WHERE name LIKE '056%'")).length === 1);
      const role = (await app.query("SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0];
      check("database", "runtime role is restricted (not superuser, no RLS bypass)", role && !role.rolsuper && !role.rolbypassrls);
      const notices = await q("SELECT purpose,version FROM privacy_notices WHERE status='ACTIVE'").catch(() => []);
      check("approval", "processing notice ACTIVE (Founder-approved text)", notices.some((n) => n.purpose === "WAITLIST_PROCESSING"), notices.map((n) => `${n.purpose} v${n.version}`).join(", "));
      check("approval", "marketing notice ACTIVE (optional)", notices.some((n) => n.purpose === "WAITLIST_MARKETING"));
      const sw = (await q("SELECT value FROM platform_settings WHERE key='waitlist_collection_active'"))[0]?.value;
      check("approval", "collection switch (owner-only) — OFF until approved", sw === false, `currently ${sw}`);
    } catch (e) { check("database", "database reachable", false, e.code || e.message); } finally { await c.end().catch(() => {}); await app.end().catch(() => {}); }
  }
  for (const r of rows) console.log(`${r.ok ? "PASS" : "FAIL"} [${r.group}] ${r.name}${r.detail ? " — " + r.detail : ""}`);
  process.exit(rows.some((r) => !r.ok && r.group !== "approval") ? 1 : 0);
})();
