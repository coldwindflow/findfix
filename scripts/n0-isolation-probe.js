"use strict";
// FINDFIX-N0-HARDENING-001: executable NEGATIVE probes between the dedicated N0 cluster and the Core cluster. Read-only; prints PASS/FAIL, never a secret.
//   node scripts/n0-isolation-probe.js .env.n0 .env
const fs = require("node:fs");
const { Client } = require("pg");
const { isolationProblems } = require("../server/n0-privileges");
const parse = (f) => Object.fromEntries(fs.readFileSync(f, "utf8").split(/\r?\n/).filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const n0 = parse(process.argv[2] || ".env.n0"), core = parse(process.argv[3] || ".env");
const rows = []; const check = (name, ok, detail = "") => rows.push(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
const tryConnect = async (url, sql = "SELECT 1") => { const c = new Client({ connectionString: url, connectionTimeoutMillis: 4000 }); try { await c.connect(); await c.query(sql); return "CONNECTED"; } catch (e) { return e.code || e.message.slice(0, 40); } finally { await c.end().catch(() => {}); } };
const retarget = (url, from) => { const u = new URL(url), f = new URL(from); u.host = f.host; u.pathname = f.pathname; return u.href; };
(async () => {
  const nApp = new URL(n0.DATABASE_URL), cApp = new URL(core.DATABASE_URL);
  check("N0 and Core use different PostgreSQL clusters", nApp.port !== cApp.port, `N0 ${nApp.port} / Core ${cApp.port}`);
  for (const [label, k] of [["context signing key", "CONTEXT_SIGNING_KEY"], ["tracking/contact-hash key", "TRACKING_LINK_KEY"]]) check(`N0 ${label} differs from Core`, n0[k] && n0[k] !== core[k]);
  check("N0 env holds no Core credential", !Object.values(n0).some((v) => v.includes(`:${cApp.port}/`) || v === core.DATABASE_URL || v === core.MIGRATION_DATABASE_URL));
  for (const db of ["findfix_ui", "findfix_uat", cApp.pathname.slice(1)]) {
    const target = retarget(n0.DATABASE_URL, `postgresql://x@${cApp.host}/${db}`);
    const r = await tryConnect(target); check(`N0 runtime credential cannot open Core database ${db}`, r !== "CONNECTED", r);
    const r2 = await tryConnect(retarget(n0.N0_OWNER_DATABASE_URL, `postgresql://x@${cApp.host}/${db}`)); check(`N0 owner credential cannot open Core database ${db}`, r2 !== "CONNECTED", r2);
  }
  const r3 = await tryConnect(retarget(core.DATABASE_URL, n0.DATABASE_URL)); check("Core runtime credential cannot open the N0 database", r3 !== "CONNECTED", r3);
  const r4 = await tryConnect(retarget(core.MIGRATION_DATABASE_URL, n0.DATABASE_URL)); check("Core owner credential cannot open the N0 database", r4 !== "CONNECTED", r4);
  const c = new Client({ connectionString: n0.DATABASE_URL }); await c.connect();
  try {
    const p = await isolationProblems(c); check("N0 runtime role limited to the N0 tables", p.length === 0, p.join("; "));
    for (const t of ["tenants", "users", "customers", "jobs", "n0_operators"]) { let code = "ALLOWED"; try { await c.query(`SELECT 1 FROM public."${t}" LIMIT 1`); } catch (e) { code = e.code; } check(`N0 runtime cannot read ${t}`, code === "42501", code); }
  } finally { await c.end(); }
  const o = new Client({ connectionString: n0.N0_OWNER_DATABASE_URL }); await o.connect();
  try {
    const counts = {}; for (const t of ["tenants", "users", "customers", "jobs", "documents", "memberships"]) counts[t] = (await o.query(`SELECT count(*)::int n FROM public."${t}"`)).rows[0].n;
    check("no tenant/business data in the N0 database", Object.values(counts).every((n) => n === 0), JSON.stringify(counts));
    const connect = (await o.query("SELECT has_database_privilege('public',current_database(),'CONNECT') AS p")).rows[0].p; check("PUBLIC cannot connect to the N0 database", connect === false);
  } finally { await o.end(); }
  console.log(rows.join("\n")); process.exit(rows.some((r) => r.startsWith("FAIL")) ? 1 : 0);
})().catch((e) => { console.error(e.message); process.exit(1); });
