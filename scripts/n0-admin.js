"use strict";
// FINDFIX-N0-HARDENING-001: restricted N0 operations CLI. It is the ONLY administration surface of the N0 database (the full Platform Admin application is never exposed to N0).
//   node --env-file=.env.n0 scripts/n0-admin.js <command> [options]     with N0_ADMIN_TOKEN=<operator token> in the environment
// Commands: stats | readiness | export --out <file> [--kind K] | notice-draft <PURPOSE> <file> | notice-activate <id> | collection off | collection on --confirm-founder-approval |
//           purge --days N --statuses A,B | maintenance | reconcile
// Authentication: an operator token (stored only as a hash in n0_operators) AND the owner database credential of the dedicated N0 cluster. VIEWER may run stats/readiness; everything else needs ADMIN.
// Every attempt (allowed or denied) is written to the append-only n0_admin_audit table without personal data. Business logic is shared with the platform console (server/waitlist-admin.js).
const fs = require("node:fs");
const crypto = require("node:crypto");
const { Client } = require("pg");
const wa = require("../server/waitlist-admin");
const { createLedger } = require("../server/n0-ledger");
const { reconcile } = require("../server/n0-reconcile");
const { runMaintenance } = require("../server/n0-maintenance");
const { database } = require("../server/db");
const { isolationProblems, CORE_SAMPLE } = require("../server/n0-privileges");
const { describe } = require("../server/otp-email");
const { APPLICANT_KINDS } = require("../server/acquisition");

const VIEW = new Set(["stats", "readiness"]);
const sha = (t) => crypto.createHash("sha256").update(t).digest("hex");
const arg = (argv, name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };

async function authenticate(c, token) {
  const op = token ? (await c.query("SELECT id,name,role FROM n0_operators WHERE token_hash=$1 AND active", [sha(token)])).rows[0] : null;
  return op || null;
}
async function audit(c, operator, action, outcome, detail = {}) { await c.query("INSERT INTO n0_admin_audit(operator,action,outcome,detail) VALUES($1,$2,$3,$4)", [operator, action, outcome, detail]); }

async function run(argv, env = process.env) {
  const [cmd, sub] = argv;
  if (!cmd) throw Object.assign(new Error("usage: n0-admin <stats|readiness|export|notice-draft|notice-activate|collection|purge|maintenance|reconcile>"), { code: "USAGE" });
  if (!/^findfix_n0[a-z0-9_]*$/.test(new URL(env.N0_OWNER_DATABASE_URL || "postgres://x/x").pathname.slice(1))) throw Object.assign(new Error("N0_OWNER_DATABASE_URL must name the dedicated N0 database"), { code: "WRONG_DATABASE" });
  const c = new Client({ connectionString: env.N0_OWNER_DATABASE_URL });
  await c.connect();
  try {
    const id = (await c.query("SELECT id::text FROM n0_identity")).rows[0];
    if (!id || id.id !== env.N0_IDENTITY_ID) throw Object.assign(new Error("identity mismatch: this is not the provisioned N0 database"), { code: "IDENTITY_MISMATCH" });
    const op = await authenticate(c, env.N0_ADMIN_TOKEN);
    const action = cmd === "collection" ? `collection_${sub}` : cmd;
    if (!op) { await audit(c, "unknown", action, "DENIED", { reason: "authentication" }); throw Object.assign(new Error("authentication failed"), { code: "DENIED" }); }
    if (!VIEW.has(cmd) && op.role !== "ADMIN") { await audit(c, op.name, action, "DENIED", { reason: "role" }); throw Object.assign(new Error("operator role is not allowed to run this command"), { code: "DENIED" }); }
    try {
      const out = await execute(c, cmd, sub, argv, env, op);
      await audit(c, op.name, action, "OK", out.audit || {});
      return out.result;
    } catch (e) { await audit(c, op.name, action, "FAILED", { code: e.code || e.name }).catch(() => {}); throw e; }
  } finally { await c.end(); }
}
async function execute(c, cmd, sub, argv, env, op) {
  const ledgerOf = () => createLedger({ dir: env.N0_LEDGER_DIR, key: env.N0_LEDGER_KEY });
  const tx = async (work) => { await c.query("BEGIN"); try { const r = await work(); await c.query("COMMIT"); return r; } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } };
  if (cmd === "stats") { const r = await wa.analytics(c); return { result: r, audit: { entries: r.totals.entries } }; }
  if (cmd === "readiness") return { result: await readiness(c, env), audit: {} };
  if (cmd === "export") {
    const out = arg(argv, "--out"); if (!out) throw new Error("--out <file> is required (personal data is never printed to the terminal)");
    const rows = await wa.exportEntries(c, arg(argv, "--kind"), APPLICANT_KINDS);
    fs.writeFileSync(out, JSON.stringify({ exported_at: new Date().toISOString(), count: rows.length, rows }, null, 1), { mode: 0o600 });
    return { result: { exported: rows.length, file: out }, audit: { count: rows.length, kind: arg(argv, "--kind") || null } };
  }
  if (cmd === "notice-draft") { const r = await tx(() => wa.draftNotice(c, sub, fs.readFileSync(argv[2], "utf8"), op.id)); return { result: r, audit: { notice: r.id, purpose: r.purpose, version: r.version } }; }
  if (cmd === "notice-activate") { const r = await tx(() => wa.activateNotice(c, sub, op.id)); return { result: r, audit: { notice: r.id, purpose: r.purpose, version: r.version } }; }
  if (cmd === "collection") {
    if (!["on", "off"].includes(sub)) throw new Error("collection on|off");
    if (sub === "on") {
      if (!argv.includes("--confirm-founder-approval")) throw Object.assign(new Error("opening collection needs --confirm-founder-approval (a release-gate decision of the owner)"), { code: "CONFIRMATION_REQUIRED" });
      const n = (await c.query("SELECT 1 FROM privacy_notices WHERE purpose='WAITLIST_PROCESSING' AND status='ACTIVE'")).rowCount;
      if (!n) throw Object.assign(new Error("an ACTIVE processing notice is required"), { code: "PRIVACY_NOTICE_NOT_ACTIVE" });
    }
    await c.query("UPDATE platform_settings SET value=$1::jsonb WHERE key='waitlist_collection_active'", [sub === "on" ? "true" : "false"]);
    return { result: { waitlist_collection_active: sub === "on" }, audit: { value: sub } };
  }
  if (cmd === "purge") {
    const days = Number(arg(argv, "--days")), statuses = (arg(argv, "--statuses") || "").split(",").filter(Boolean);
    if (!statuses.length) throw new Error("--statuses is required (no default retention exists)");
    wa.setLedger(ledgerOf());
    const r = await tx(() => wa.purge(c, { days, statuses }, { kind: "PLATFORM", id: op.id }));
    return { result: r, audit: { purged: r.purged, days, statuses } };
  }
  if (cmd === "maintenance") {
    const days = arg(argv, "--days"), statuses = (arg(argv, "--statuses") || "").split(",").filter(Boolean);
    wa.setLedger(ledgerOf());
    const db = database(env.N0_OWNER_DATABASE_URL);
    try { const r = await runMaintenance(db, { retention: days ? { days: Number(days), statuses } : null, operator: op.name }); return { result: r, audit: { removed_challenges: r.expired_challenges_removed } }; } finally { await db.pool.end(); }
  }
  if (cmd === "reconcile") {
    const db = database(env.N0_OWNER_DATABASE_URL);
    try { const r = await reconcile(db, ledgerOf()); return { result: r, audit: r }; } finally { await db.pool.end(); }
  }
  throw new Error("unknown command");
}
// Technical checks (exit code 1 on any FAIL) and approval items (reported, not failures).
async function readiness(c, env) {
  const rows = []; const add = (group, name, ok, detail = "") => rows.push({ group, name, ok, detail });
  const counts = {};
  for (const t of CORE_SAMPLE.filter((x) => !x.startsWith("n0_"))) { try { counts[t] = (await c.query(`SELECT count(*)::int n FROM public."${t}"`)).rows[0].n; } catch { counts[t] = "n/a"; } }
  add("isolation", "no Core/tenant data in the N0 database", Object.values(counts).every((n) => n === 0 || n === "n/a"), JSON.stringify(Object.fromEntries(Object.entries(counts).filter(([, n]) => n))));
  const problems = await isolationProblems(c, "findfix_app"); add("isolation", "runtime role limited to the N0 tables", problems.length === 0, problems.join("; "));
  let ledgerOk = false, detail = "";
  try { const l = createLedger({ dir: env.N0_LEDGER_DIR, key: env.N0_LEDGER_KEY }).verify(); const rc = (await c.query("SELECT value FROM n0_state WHERE key='reconciled'")).rows[0]?.value; ledgerOk = !rc ? l.seq === 0 : rc.seq === l.seq && rc.head === l.head; detail = `records ${l.seq}; reconciled ${rc ? rc.seq : "never"}`; } catch (e) { detail = e.code || e.message; }
  add("ledger", "erasure ledger verifies and the database is reconciled with it", ledgerOk, detail);
  const otp = describe(env); add("approval", "OTP provider configured and confirmed (Founder approval)", otp.ready, otp.ready ? otp.mode : otp.problems.join("; "));
  const notices = (await c.query("SELECT purpose,version FROM privacy_notices WHERE status='ACTIVE'")).rows;
  add("approval", "processing notice ACTIVE", notices.some((n) => n.purpose === "WAITLIST_PROCESSING"), notices.map((n) => `${n.purpose} v${n.version}`).join(","));
  add("approval", "retention period configured (Founder decision)", !!env.N0_RETENTION_DAYS, env.N0_RETENTION_DAYS ? `${env.N0_RETENTION_DAYS} days` : "not configured");
  const sw = (await c.query("SELECT value FROM platform_settings WHERE key='waitlist_collection_active'")).rows[0]?.value; add("approval", "collection switch OFF until approved", sw === false, `currently ${sw}`);
  return { ok: rows.filter((r) => r.group !== "approval").every((r) => r.ok), checks: rows };
}
module.exports = { run };
if (require.main === module) run(process.argv.slice(2)).then((r) => { console.log(JSON.stringify(r, null, 1)); process.exit(r && r.ok === false ? 1 : 0); }, (e) => { console.error(`${e.code || "ERROR"}: ${e.message}`); process.exit(e.code === "DENIED" ? 2 : 1); });
