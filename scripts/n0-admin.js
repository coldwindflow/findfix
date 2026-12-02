"use strict";
// FINDFIX-N0 restricted operations CLI. It is the ONLY administration surface of the N0 database (the full Platform Admin application is never exposed to N0).
//   node --env-file=.env.n0 scripts/n0-admin.js <command> [options]     with N0_ADMIN_TOKEN=<operator token> in the environment
// Commands: stats | readiness | ledger-verify | export --out <file> [--kind K] | audit-export --out <file> [--after SEQ] | notice-draft <PURPOSE> <file> | notice-activate <id> |
//           collection off | collection on --confirm-founder-approval | purge --days N --statuses A,B | maintenance | reconcile |
//           erase (--ref REFCODE | --contact <e-mail or phone>) --reason "<text>" | ledger-rotate <NEWKID> --confirm-key-rotation
// Authentication: an operator token (stored only as a hash in n0_operators) AND the restricted administration database role findfix_n0_admin (N0_ADMIN_DATABASE_URL).
// The CLI refuses a superuser, a BYPASSRLS role, any other role, or an administration role with privileges beyond server/n0-privileges.js ADMIN.
// VIEWER may run stats/readiness/ledger-verify; everything else needs ADMIN. Every attempt (allowed or denied) is written to the append-only n0_admin_audit without personal data.
// Files written (export, audit-export) are owner-only (POSIX 0600 / Windows ACL current user + SYSTEM) and verified; personal data is never printed to the terminal.
const fs = require("node:fs");
const crypto = require("node:crypto");
const { Client } = require("pg");
const wa = require("../server/waitlist-admin");
const { createLedger } = require("../server/n0-ledger");
const { ledgerFromEnv } = require("../server/n0-config");
const { reconcile, checkBinding } = require("../server/n0-reconcile");
const { runMaintenance } = require("../server/n0-maintenance");
const { database } = require("../server/db");
const { isolationProblems, CORE_SAMPLE, ADMIN } = require("../server/n0-privileges");
const { describe } = require("../server/otp-email");
const { APPLICANT_KINDS, normalizeContact } = require("../server/acquisition");
const { idHash } = require("../server/cdp");
const { secureFile, aclProblems } = require("../server/fs-secure");
const { ledgerAclProblems } = require("../server/n0-main");

const VIEW = new Set(["stats", "readiness", "ledger-verify"]);
const sha = (t) => crypto.createHash("sha256").update(t).digest("hex");
const arg = (argv, name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const refuse = (code, message) => { throw Object.assign(new Error(message), { code }); };

async function authenticate(c, token) {
  return token ? (await c.query("SELECT id,name,role FROM n0_operators WHERE token_hash=$1 AND active", [sha(token)])).rows[0] || null : null;
}
async function audit(c, operator, action, outcome, detail = {}) { await c.query("INSERT INTO n0_admin_audit(operator,action,outcome,detail) VALUES($1,$2,$3,$4)", [operator, action, outcome, detail]); }
// The connection must be the restricted administration role of THIS N0 database.
async function checkRole(c, env) {
  const who = (await c.query("SELECT current_user AS u,current_database() AS d,(SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=current_user) AS elevated")).rows[0];
  if (who.elevated) refuse("ELEVATED_ROLE", "refused: the administration CLI never runs as a superuser or BYPASSRLS role");
  if (who.u !== "findfix_n0_admin") refuse("WRONG_ROLE", "refused: N0_ADMIN_DATABASE_URL must use the restricted findfix_n0_admin role");
  if (who.d !== env.N0_DATABASE_NAME) refuse("WRONG_DATABASE", "refused: connected to an unexpected database");
  const problems = await isolationProblems(c, who.u, ADMIN, []);
  if (problems.length) refuse("ADMIN_ROLE_OVER_PRIVILEGED", "refused: administration role has privileges beyond the N0 set: " + problems.join("; "));
}
async function run(argv, env = process.env) {
  const [cmd, sub] = argv;
  if (!cmd) refuse("USAGE", "usage: n0-admin <stats|readiness|ledger-verify|export|audit-export|notice-draft|notice-activate|collection|purge|maintenance|reconcile|erase|ledger-rotate>");
  let url; try { url = new URL(env.N0_ADMIN_DATABASE_URL || ""); } catch { refuse("WRONG_DATABASE", "N0_ADMIN_DATABASE_URL is required (restricted administration role)"); }
  if (!/^findfix_n0[a-z0-9_]*$/.test(url.pathname.slice(1))) refuse("WRONG_DATABASE", "N0_ADMIN_DATABASE_URL must name the dedicated N0 database");
  const c = new Client({ connectionString: url.href });
  await c.connect();
  try {
    await checkRole(c, env);
    const id = (await c.query("SELECT id::text FROM n0_identity")).rows[0];
    if (!id || id.id !== env.N0_IDENTITY_ID) refuse("IDENTITY_MISMATCH", "identity mismatch: this is not the provisioned N0 database");
    const op = await authenticate(c, env.N0_ADMIN_TOKEN);
    const action = cmd === "collection" ? `collection_${sub}` : cmd;
    if (!op) { await audit(c, "unknown", action, "DENIED", { reason: "authentication" }); refuse("DENIED", "authentication failed"); }
    if (!VIEW.has(cmd) && op.role !== "ADMIN") { await audit(c, op.name, action, "DENIED", { reason: "role" }); refuse("DENIED", "operator role is not allowed to run this command"); }
    try {
      const out = await execute(c, cmd, sub, argv, env, op);
      await audit(c, op.name, action, "OK", out.audit || {});
      return out.result;
    } catch (e) { await audit(c, op.name, action, "FAILED", { code: e.code || e.name }).catch(() => {}); throw e; }
  } finally { await c.end(); }
}
function writePrivate(out, content) {
  if (!out) refuse("USAGE", "--out <file> is required (data is never printed to the terminal)");
  fs.writeFileSync(out, content, { mode: 0o600, flag: "wx" }); // never overwrite an existing file
  try { secureFile(out); const p = aclProblems(out); if (p.length) throw new Error(p.join("; ")); }
  catch (e) { fs.rmSync(out, { force: true }); refuse("EXPORT_ACL", "refused: could not restrict the export file to its owner: " + e.message); }
  return sha(content);
}
async function execute(c, cmd, sub, argv, env, op) {
  const ledgerOf = () => createLedger(ledgerFromEnv(env));
  const tx = async (work) => { await c.query("BEGIN"); try { const r = await work(); await c.query("COMMIT"); return r; } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } };
  const adminDb = () => database(env.N0_ADMIN_DATABASE_URL);
  if (cmd === "stats") { const r = await wa.analytics(c); return { result: r, audit: { entries: r.totals.entries } }; }
  if (cmd === "readiness") return { result: await readiness(c, env), audit: {} };
  if (cmd === "ledger-verify") { const st = ledgerOf().verify(); await checkBinding(c, st); return { result: { ok: true, seq: st.seq, records: st.records.length, kid: st.kid }, audit: { seq: st.seq } }; }
  if (cmd === "export") {
    const rows = await wa.exportEntries(c, arg(argv, "--kind"), APPLICANT_KINDS);
    const digest = writePrivate(arg(argv, "--out"), JSON.stringify({ exported_at: new Date().toISOString(), count: rows.length, rows }, null, 1));
    return { result: { exported: rows.length, file: arg(argv, "--out"), sha256: digest }, audit: { count: rows.length, kind: arg(argv, "--kind") || null, sha256: digest } };
  }
  // Preservation of the administration audit on external storage: a JSON-lines copy with a SHA-256 digest that the operator stores on write-once media.
  if (cmd === "audit-export") {
    const after = Number(arg(argv, "--after") || 0);
    if (!Number.isInteger(after) || after < 0) refuse("USAGE", "--after must be a sequence number");
    const rows = (await c.query("SELECT seq,at,operator,action,outcome,detail FROM n0_admin_audit WHERE seq>$1 ORDER BY seq", [after])).rows;
    const digest = writePrivate(arg(argv, "--out"), rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""));
    return { result: { rows: rows.length, last_seq: rows.at(-1)?.seq ?? after, sha256: digest }, audit: { rows: rows.length, after, sha256: digest } };
  }
  if (cmd === "notice-draft") { const r = await tx(() => wa.draftNotice(c, sub, fs.readFileSync(argv[2], "utf8"), op.id)); return { result: r, audit: { notice: r.id, purpose: r.purpose, version: r.version } }; }
  if (cmd === "notice-activate") { const r = await tx(() => wa.activateNotice(c, sub, op.id)); return { result: r, audit: { notice: r.id, purpose: r.purpose, version: r.version } }; }
  if (cmd === "collection") {
    if (!["on", "off"].includes(sub)) refuse("USAGE", "collection on|off");
    if (sub === "on") {
      if (!argv.includes("--confirm-founder-approval")) refuse("CONFIRMATION_REQUIRED", "opening collection needs --confirm-founder-approval (a release-gate decision of the owner)");
      if (!(await c.query("SELECT 1 FROM privacy_notices WHERE purpose='WAITLIST_PROCESSING' AND status='ACTIVE'")).rowCount) refuse("PRIVACY_NOTICE_NOT_ACTIVE", "an ACTIVE processing notice is required");
    }
    await tx(() => c.query("UPDATE platform_settings SET value=$1::jsonb WHERE key='waitlist_collection_active'", [sub === "on" ? "true" : "false"]));
    return { result: { waitlist_collection_active: sub === "on" }, audit: { value: sub } };
  }
  // Erasure on a verified request received outside the subject's manage code (operator, reason and outcome are audited; the ledger records the reference only).
  if (cmd === "erase") {
    const reason = String(arg(argv, "--reason") || "").trim(), ref = arg(argv, "--ref"), contactRaw = arg(argv, "--contact");
    if (reason.length < 5 || reason.length > 200) refuse("REASON_REQUIRED", "--reason \"<5-200 characters>\" is required");
    if (!!ref === !!contactRaw) refuse("USAGE", "exactly one of --ref REFCODE or --contact <e-mail or phone>");
    let where, value;
    if (ref) { if (!/^[A-Z0-9]{8}$/.test(ref)) refuse("USAGE", "invalid reference"); where = "ref_code=$1"; value = ref; }
    else { const k = normalizeContact(contactRaw); if (!k) refuse("USAGE", "invalid contact"); if (!/^[a-f0-9]{64}$/.test(env.TRACKING_LINK_KEY || "")) refuse("CONTACT_HASH_KEY_REQUIRED", "TRACKING_LINK_KEY is required to find a contact"); where = "contact_hash=$1"; value = idHash("WAITLIST:" + k.kind, k.value); }
    wa.setLedger(ledgerOf());
    try {
      const r = await tx(async () => {
        const e = (await c.query(`SELECT id,ref_code FROM waitlist_entries WHERE ${where} AND erased_at IS NULL FOR UPDATE`, [value])).rows[0];
        if (!e) refuse("NOT_FOUND", "no matching, non-erased entry");
        await wa.eraseEntry(c, e, "PLATFORM", { kind: "PLATFORM", id: op.id }, { reason, operator: op.name, via: "n0-admin" });
        return e.ref_code;
      });
      return { result: { erased: true, ref_code: r }, audit: { ref_code: r, reason } };
    } finally { wa.setLedger(null); }
  }
  if (cmd === "ledger-rotate") {
    if (!argv.includes("--confirm-key-rotation")) refuse("CONFIRMATION_REQUIRED", "ledger-rotate needs --confirm-key-rotation; the new key id must already be in N0_LEDGER_KEYS and the old key must be kept for verification");
    const r = ledgerOf().rotate(sub);
    await tx(() => c.query("INSERT INTO n0_state(key,value) VALUES('ledger_anchor',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=now() WHERE (n0_state.value->>'seq')::bigint < (EXCLUDED.value->>'seq')::bigint", [{ seq: r.seq, head: r.head }]));
    return { result: { rotated_to: r.kid, seq: r.seq }, audit: { kid: r.kid, seq: r.seq } };
  }
  if (cmd === "purge") {
    const days = Number(arg(argv, "--days")), statuses = (arg(argv, "--statuses") || "").split(",").filter(Boolean);
    if (!statuses.length) refuse("USAGE", "--statuses is required (no default retention exists)");
    wa.setLedger(ledgerOf());
    try { const r = await tx(() => wa.purge(c, { days, statuses }, { kind: "PLATFORM", id: op.id })); return { result: r, audit: { purged: r.purged, days, statuses } }; } finally { wa.setLedger(null); }
  }
  if (cmd === "maintenance") {
    const days = arg(argv, "--days"), statuses = (arg(argv, "--statuses") || "").split(",").filter(Boolean);
    wa.setLedger(ledgerOf());
    const db = adminDb();
    try { const r = await runMaintenance(db, { retention: days ? { days: Number(days), statuses } : null, operator: op.name, context: false }); return { result: r, audit: { removed_challenges: r.expired_challenges_removed } }; }
    finally { wa.setLedger(null); await db.pool.end(); }
  }
  if (cmd === "reconcile") {
    const db = adminDb();
    try { const r = await reconcile(db, ledgerOf(), { context: false, operator: op.name }); return { result: r, audit: r }; } finally { await db.pool.end(); }
  }
  refuse("USAGE", "unknown command");
}
// Technical checks (exit code 1 on any FAIL) and approval items (reported, not failures).
async function readiness(c, env) {
  const rows = []; const add = (group, name, ok, detail = "") => rows.push({ group, name, ok, detail });
  const counts = {};
  for (const t of CORE_SAMPLE.filter((x) => !x.startsWith("n0_"))) { try { counts[t] = (await c.query(`SELECT count(*)::int n FROM public."${t}"`)).rows[0].n; } catch { counts[t] = "n/a"; } }
  add("isolation", "no Core/tenant data reachable from the administration role", Object.values(counts).every((n) => n === 0 || n === "n/a"), JSON.stringify(Object.fromEntries(Object.entries(counts).filter(([, n]) => n && n !== "n/a"))));
  const problems = await isolationProblems(c, "findfix_app"); add("isolation", "runtime role limited to the N0 tables", problems.length === 0, problems.join("; "));
  let ledgerOk = false, detail = "";
  try {
    const l = ledgerFromEnv(env), st = createLedger(l).verify(); await checkBinding(c, st);
    const rc = (await c.query("SELECT value FROM n0_state WHERE key='reconciled'")).rows[0]?.value;
    ledgerOk = !!rc && rc.seq === st.seq && rc.head === st.head; detail = `seq ${st.seq}; reconciled ${rc ? rc.seq : "never"}; mirror ${l.mirrorDir ? "configured" : "not configured"}`;
    const acl = ledgerAclProblems(l); add("ledger", "ledger, checkpoint and mirror are owner-only", acl.length === 0, acl.join("; "));
  } catch (e) { detail = e.code || e.message; }
  add("ledger", "erasure ledger verifies, is bound to this database and reconciled", ledgerOk, detail);
  const otp = describe(env); add("approval", "OTP provider configured and confirmed (Founder approval)", otp.ready, otp.ready ? otp.mode : otp.problems.join("; "));
  add("approval", "human verification (Turnstile) configured (Founder decision D13)", !!env.N0_TURNSTILE_SECRET && !env.N0_TURNSTILE_VERIFY_URL, env.N0_TURNSTILE_SECRET ? (env.N0_TURNSTILE_VERIFY_URL ? "synthetic test endpoint" : "configured") : "not configured");
  add("approval", "edge authentication key configured (trusted ingress)", /^[a-f0-9]{64}$/.test(env.N0_EDGE_KEY || ""), env.N0_EDGE_KEY ? "configured" : "not configured");
  add("approval", "independent ledger mirror configured (Founder decision D14)", !!env.N0_LEDGER_MIRROR_DIR, env.N0_LEDGER_MIRROR_DIR ? "configured" : "not configured");
  const notices = (await c.query("SELECT purpose,version FROM privacy_notices WHERE status='ACTIVE'")).rows;
  add("approval", "processing notice ACTIVE", notices.some((n) => n.purpose === "WAITLIST_PROCESSING"), notices.map((n) => `${n.purpose} v${n.version}`).join(","));
  add("approval", "retention period configured (Founder decision)", !!env.N0_RETENTION_DAYS, env.N0_RETENTION_DAYS ? `${env.N0_RETENTION_DAYS} days` : "not configured");
  const sw = (await c.query("SELECT value FROM platform_settings WHERE key='waitlist_collection_active'")).rows[0]?.value; add("approval", "collection switch OFF until approved", sw === false, `currently ${sw}`);
  return { ok: rows.filter((r) => r.group !== "approval").every((r) => r.ok), checks: rows };
}
module.exports = { run };
if (require.main === module) run(process.argv.slice(2)).then((r) => { console.log(JSON.stringify(r, null, 1)); process.exit(r && r.ok === false ? 1 : 0); }, (e) => { console.error(`${e.code || "ERROR"}: ${e.message}`); process.exit(e.code === "DENIED" ? 2 : 1); });
