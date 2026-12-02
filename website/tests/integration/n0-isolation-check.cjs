"use strict";
// Read-only isolation check for the N0 pre-registration database and keys (Core SEC-FINAL-001 P2-3 release condition:
// "run N0 against a DEDICATED database that contains only pre-registration data, with its own signing key").
// Does not modify anything. Prints booleans, table names and counts only — never a key, contact or connection string.
//
//   BACKEND_DIR=<extracted Core (for its pg module)> node tests/integration/n0-isolation-check.cjs <n0.env> [--other-env <full-app.env>]
// Exit 1 on any FAIL. WARN lines are known Core-side privileges that only the Core owner can change.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const args = process.argv.slice(2);
const envFile = args[0];
const otherIdx = args.indexOf("--other-env");
const otherFile = otherIdx > -1 ? args[otherIdx + 1] : null;
if (!envFile || !process.env.BACKEND_DIR) { console.error("usage: BACKEND_DIR=<core> node n0-isolation-check.cjs <n0.env> [--other-env <file>]"); process.exit(2); }
const { Client } = require(path.join(process.env.BACKEND_DIR, "node_modules", "pg"));
const parse = (f) => Object.fromEntries(fs.readFileSync(f, "utf8").split(/\r?\n/).filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const env = parse(envFile);
if (env.N0_OWNER_DATABASE_URL && !env.MIGRATION_DATABASE_URL) env.MIGRATION_DATABASE_URL = env.N0_OWNER_DATABASE_URL; // hardened layout (Core 60227ec)
const ALLOWED_NAMES = new Set(["privacy_notices", "platform_settings", "schema_migrations", "auth_limits", "platform_audit"]);
// waitlist_* = pre-registration data; n0_* = N0 identity, operators, admin audit and ledger anchor (Core 60227ec)
const ALLOWED = { has: (t) => ALLOWED_NAMES.has(t) || t.startsWith("waitlist_") || t.startsWith("n0_") };
const rows = [];
const check = (level, name, ok, detail = "") => rows.push({ level: ok ? "PASS" : level, name, detail });
const h = (v) => crypto.createHash("sha256").update(String(v ?? "")).digest("hex").slice(0, 12);

(async () => {
  const app = new URL(env.DATABASE_URL), owner = new URL(env.MIGRATION_DATABASE_URL || env.DATABASE_URL);
  check("FAIL", "database name is findfix_* and the runtime role is findfix_app", /^\/findfix_[a-z0-9_]+$/.test(app.pathname) && decodeURIComponent(app.username) === "findfix_app", app.pathname);
  check("FAIL", "runtime and migration URLs name the same database", app.pathname === owner.pathname && app.hostname === owner.hostname && app.port === owner.port);
  const c = new Client({ connectionString: owner.href });
  await c.connect();
  try {
    const tables = (await c.query("SELECT c.relname, COALESCE(s.n_live_tup,0)::bigint AS est FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_stat_user_tables s ON s.relid=c.oid WHERE n.nspname='public' AND c.relkind='r' ORDER BY 1")).rows;
    const offenders = [];
    for (const t of tables) {
      if (ALLOWED.has(t.relname)) continue;
      const n = Number((await c.query(`SELECT count(*)::bigint n FROM public."${t.relname}"`)).rows[0].n); // exact when the owner can see rows (superuser/BYPASSRLS or no FORCE RLS)
      const worst = Math.max(n, Number(t.est)); // the statistics estimate is not RLS-filtered
      if (worst > 0) offenders.push(`${t.relname}=${worst}`);
    }
    check("FAIL", `no rows outside the pre-registration tables (${tables.length} tables inspected)`, offenders.length === 0, offenders.join(", "));
    const wl = (await c.query("SELECT count(*)::int n FROM waitlist_entries")).rows[0].n;
    console.log(`info  waitlist_entries rows: ${wl}`);
    const role = (await c.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname='findfix_app'")).rows[0];
    check("FAIL", "runtime role findfix_app is not superuser and cannot bypass RLS", Boolean(role) && !role.rolsuper && !role.rolbypassrls);
    for (const [tbl, priv] of [["users", "UPDATE"], ["waitlist_entries", "DELETE"], ["memberships", "UPDATE"]]) {
      const has = (await c.query("SELECT has_table_privilege('findfix_app', $1, $2) p", [`public.${tbl}`, priv]).catch(() => ({ rows: [{ p: null }] }))).rows[0].p;
      if (has) rows.push({ level: "WARN", name: `findfix_app holds ${priv} on ${tbl} (Core SEC-FINAL-001 P2-3: least-privilege role is a Core-owner follow-up)`, detail: "" });
    }
  } finally { await c.end(); }
  check("FAIL", "N0 CONTEXT_SIGNING_KEY and TRACKING_LINK_KEY are 64-hex values", /^[a-f0-9]{64}$/.test(env.CONTEXT_SIGNING_KEY || "") && /^[a-f0-9]{64}$/.test(env.TRACKING_LINK_KEY || ""));
  if (otherFile) {
    const o = parse(otherFile);
    check("FAIL", "N0 signing key differs from the full application's", Boolean(o.CONTEXT_SIGNING_KEY) && h(o.CONTEXT_SIGNING_KEY) !== h(env.CONTEXT_SIGNING_KEY), `n0=${h(env.CONTEXT_SIGNING_KEY)} other=${h(o.CONTEXT_SIGNING_KEY)} (digest prefixes)`);
    check("FAIL", "N0 contact-hash key differs from the full application's", Boolean(o.TRACKING_LINK_KEY) && h(o.TRACKING_LINK_KEY) !== h(env.TRACKING_LINK_KEY));
    check("FAIL", "N0 database is a different database from the full application's", Boolean(o.DATABASE_URL) && new URL(o.DATABASE_URL).host + new URL(o.DATABASE_URL).pathname !== app.host + app.pathname);
  } else rows.push({ level: "WARN", name: "key/database separation from the full application was not compared (pass --other-env <file>)", detail: "" });
  for (const r of rows) console.log(`${r.level.padEnd(5)} ${r.name}${r.detail ? " — " + r.detail : ""}`);
  process.exit(rows.some((r) => r.level === "FAIL") ? 1 : 0);
})().catch((e) => { console.error("ERROR", e.code || e.message); process.exit(2); });
