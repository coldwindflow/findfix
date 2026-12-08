"use strict";
// FINDFIX-N0 restricted operations CLI. It is the ONLY administration surface of the N0 database (the full Platform Admin application is never exposed to N0).
//   node --env-file=.env.n0 scripts/n0-admin.js <command> [options]     with N0_ADMIN_TOKEN=<operator token> in the environment
// Commands: readiness | ledger-verify                                     (VIEWER or ADMIN)
//           stats | export --out <file> [--kind K --status S --province P --trade T --source U --since D --until D --format json|csv] | audit-export --out <file> [--after SEQ] | notice-draft <PURPOSE> <file> | notice-activate <id> |
//           collection off | collection on --confirm-founder-approval <decision reference> | purge --days N --statuses A,B | maintenance | reconcile |
//           list [filters] | set-status --ref REFCODE --status S | withdraw-marketing --ref REFCODE | erase (--ref REFCODE | --contact <e-mail or phone>) --reason <REASON CODE> [--case <ticket id>] | ledger-rotate <ACTIVE KID> --confirm-key-rotation   (ADMIN)
// Authentication happens IN THE DATABASE: the CLI connects with the restricted role findfix_n0_admin (N0_ADMIN_DATABASE_URL) and opens an operator session with
// n0_admin_login(token). Without that session every row policy of the role denies access, so the database credential alone reads and changes nothing (n0_003).
// The database writes the audit identity itself (operator from the session, database user, backend, client address); its own triggers audit every row the role changes.
// The CLI refuses a superuser, a BYPASSRLS role, any other role, or an administration role with privileges beyond server/n0-privileges.js ADMIN.
// Files written (export, audit-export) are created empty, restricted to the owner (POSIX 0600 / Windows DACL rebuilt for the current user + SYSTEM) and verified BEFORE any
// data is written; personal data is never printed to the terminal. A VIEWER host needs only the public ledger keys (N0_LEDGER_VERIFY_KEYS).
const fs = require("node:fs");
const crypto = require("node:crypto");
const wa = require("../server/waitlist-admin");
const { Client } = require("pg");
const { createLedger } = require("../server/n0-ledger");
const { ledgerFromEnv, n0Config } = require("../server/n0-config");
const { reconcile, checkBinding, ledgeredAppend, preparePrivacy } = require("../server/n0-reconcile");
const { verifierClient } = require("../server/n0-verifier");
const { runMaintenance } = require("../server/n0-maintenance");
const { isolationProblems, CORE_SAMPLE, ADMIN, ADMIN_FUNCTIONS } = require("../server/n0-privileges");
const { describe } = require("../server/otp-email");
const { APPLICANT_KINDS, normalizeContact } = require("../server/acquisition");
const { idHash } = require("../server/cdp");
const { secureFile, aclProblems } = require("../server/fs-secure");
const { ledgerAclProblems } = require("../server/n0-main");

const VIEW = new Set(["readiness", "ledger-verify"]);
// Erasure reasons are codes, never free text: the audit and event trails are permanent and must not collect personal data.
const REASONS = ["SUBJECT_REQUEST_EMAIL", "SUBJECT_REQUEST_PHONE", "SUBJECT_REQUEST_WRITTEN", "LEGAL_REQUIREMENT", "DUPLICATE_ENTRY", "TEST_DATA"];
const sha = (t) => crypto.createHash("sha256").update(t).digest("hex");
const arg = (argv, name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const refuse = (code, message) => { throw Object.assign(new Error(message), { code }); };
// Database refusals carry their reason as the message (RAISE EXCEPTION '<CODE>'): surface it as the error code.
const dbCode = (e) => (/^[A-Z][A-Z0-9_]{3,60}$/.test(e.message || "") ? Object.assign(e, { code: e.message }) : e);

async function audit(c, operator, action, outcome, detail = {}) { await c.query("INSERT INTO n0_admin_audit(operator,action,outcome,detail) VALUES($1,$2,$3,$4)", [operator, action, outcome, detail]); }
// The connection must be the restricted administration role of THIS N0 database.
async function checkRole(c, env) {
  const who = (await c.query("SELECT current_user AS u,current_database() AS d,(SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=current_user) AS elevated")).rows[0];
  if (who.elevated) refuse("ELEVATED_ROLE", "refused: the administration CLI never runs as a superuser or BYPASSRLS role");
  if (who.u !== "findfix_n0_admin") refuse("WRONG_ROLE", "refused: N0_ADMIN_DATABASE_URL must use the restricted findfix_n0_admin role");
  if (who.d !== env.N0_DATABASE_NAME) refuse("WRONG_DATABASE", "refused: connected to an unexpected database");
  const problems = await isolationProblems(c, who.u, ADMIN, ADMIN_FUNCTIONS);
  if (problems.length) refuse("ADMIN_ROLE_OVER_PRIVILEGED", "refused: administration role has privileges beyond the N0 set: " + problems.join("; "));
}
async function run(argv, env = process.env) {
  if (env.N0_VERIFIER_DATABASE_URL) refuse("N0_VERIFIER_CREDENTIALS_NOT_ISOLATED", "the verifier database credential belongs only to the verifier service");
  const [cmd, sub] = argv;
  if (!cmd) refuse("USAGE", "usage: n0-admin <stats|readiness|ledger-verify|export|audit-export|notice-draft|notice-activate|collection|purge|maintenance|reconcile|erase|withdraw-marketing|list|set-status|ledger-rotate>");
  let url; try { url = new URL(env.N0_ADMIN_DATABASE_URL || ""); } catch { refuse("WRONG_DATABASE", "N0_ADMIN_DATABASE_URL is required (restricted administration role)"); }
  if (!/^findfix_n0[a-z0-9_]*$/.test(url.pathname.slice(1))) refuse("WRONG_DATABASE", "N0_ADMIN_DATABASE_URL must name the dedicated N0 database");
  const c = new Client({ connectionString: url.href });
  await c.connect();
  try {
    await checkRole(c, env);
    const id = (await c.query("SELECT id::text FROM n0_identity")).rows[0];
    if (!id || id.id !== env.N0_IDENTITY_ID) refuse("IDENTITY_MISMATCH", "identity mismatch: this is not the provisioned N0 database");
    const action = cmd === "collection" ? `collection_${sub}` : cmd;
    const op = (await c.query("SELECT n0_admin_login($1,$2) AS s", [env.N0_ADMIN_TOKEN || "", action])).rows[0].s; // the database audits a failed login itself
    if (!op) refuse("DENIED", "authentication failed");
    if (!VIEW.has(cmd) && op.role !== "ADMIN") { await audit(c, op.name, action, "DENIED", { reason: "role" }); refuse("DENIED", "operator role is not allowed to run this command"); }
    try {
      const out = await execute(c, cmd, sub, argv, env, op);
      await audit(c, op.name, action, "OK", out.audit || {});
      return out.result;
    } catch (e) { dbCode(e); await audit(c, op.name, action, "FAILED", { code: e.code || e.name }).catch(() => {}); throw e; }
  } finally { await c.end(); }
}
// Owner-only output file: created empty (never overwriting), restricted and verified, and only then filled.
function writePrivate(out, content) {
  if (!out) refuse("USAGE", "--out <file> is required (data is never printed to the terminal)");
  fs.closeSync(fs.openSync(out, "wx", 0o600));
  try { secureFile(out); const p = aclProblems(out); if (p.length) throw new Error(p.join("; ")); }
  catch (e) { fs.rmSync(out, { force: true }); refuse("EXPORT_ACL", "refused: could not restrict the export file to its owner: " + e.message); }
  fs.writeFileSync(out, content, { flag: "r+" });
  return sha(content);
}
async function execute(c, cmd, sub, argv, env, op) {
  const ledgerOf = (sign = true) => {
    const ledger = createLedger(ledgerFromEnv(env, { sign }));
    if (sign) ledger.attest = verifierClient(env);
    return ledger;
  };
  const tx = async (work) => { await c.query("BEGIN"); try { const r = await work(); await c.query("COMMIT"); return r; } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } };
  const one = { tx: (_ctx, work) => tx(() => work(c)) }; // the operator session belongs to THIS connection: every step runs on it
  if (cmd === "stats") { const r = await tx(async () => { await preparePrivacy(c, ledgerOf(false)); return wa.analytics(c); }); return { result: r, audit: { entries: r.totals.entries } }; }
  if (cmd === "readiness") return { result: await readiness(c, env), audit: {} };
  if (cmd === "ledger-verify") { const l = ledgerOf(false), st = l.verify(); await checkBinding(c, st, l); return { result: { ok: true, seq: st.seq, records: st.records.length, kid: st.kid }, audit: { seq: st.seq } }; }
  const FILTERS = ["kind", "status", "province", "trade", "source", "ref", "since", "until", "limit"];
  const filtersOf = () => Object.fromEntries(FILTERS.map((k) => [k, arg(argv, "--" + k)]).filter(([, v]) => v !== undefined));
  const csv = (rows) => {
    const cols = ["ref_code", "kind", "display_name", "contact_kind", "contact_value", "province", "trade", "trade_label", "status", "marketing_consent", "referrals", "created_at"];
    // a leading = + - @ would be run as a formula by a spreadsheet: neutralise it
    const cell = (v) => { let s = v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : String(v); if (/^[=+@\t\r-]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    return cols.join(",") + "\n" + rows.map((r) => cols.map((k) => cell(r[k])).join(",")).join("\n") + (rows.length ? "\n" : "");
  };
  // Pseudonymous working list (reference code, kind, province, service, status, source, referrals, marketing consent): no name or contact is printed to the terminal.
  if (cmd === "list") {
    const f = filtersOf();
    const rows = await tx(async () => { await preparePrivacy(c, ledgerOf(false)); return wa.queryEntries(c, f, APPLICANT_KINDS, { personal: false, max: 1000 }); });
    return { result: { count: rows.length, rows: rows.map(({ id, ...r }) => r) }, audit: { count: rows.length, filters: Object.keys(f) } };
  }
  if (cmd === "set-status") {
    const ref = arg(argv, "--ref"), status = arg(argv, "--status");
    if (!/^[A-Z0-9]{8}$/.test(ref || "") || !wa.STATUSES.includes(status)) refuse("USAGE", "set-status --ref REFCODE --status " + wa.STATUSES.join("|"));
    const result = await tx(async () => {
      await preparePrivacy(c, ledgerOf(false));
      const { rows: [entry] } = await c.query("SELECT id,status FROM waitlist_entries WHERE ref_code=$1 AND erased_at IS NULL FOR UPDATE", [ref]);
      if (!entry) return null;
      if (entry.status !== status) {
        await c.query("UPDATE waitlist_entries SET status=$2 WHERE id=$1", [entry.id, status]);
        await c.query("INSERT INTO waitlist_events(entry_id,action,actor,actor_id,detail) VALUES($1,'status_changed','PLATFORM',$2,$3)", [entry.id, op.id, { status, from: entry.status }]);
      }
      return { ref_code: ref, status, previous: entry.status };
    });
    if (!result) refuse("NOT_FOUND", "no matching, non-erased entry");
    return { result, audit: { ref_code: ref, status, previous: result.previous } };
  }
  // Personal data goes to an owner-only file, never to the terminal. Same filters as list; --format json (default) or csv.
  if (cmd === "export") {
    const f = filtersOf(), format = arg(argv, "--format") || "json";
    if (!["json", "csv"].includes(format)) refuse("USAGE", "--format json|csv");
    const rows = await tx(async () => {
      await preparePrivacy(c, ledgerOf(false));
      return wa.exportEntries(c, f.kind, APPLICANT_KINDS, f);
    });
    const body = format === "csv" ? csv(rows) : JSON.stringify({ exported_at: new Date().toISOString(), count: rows.length, rows }, null, 1);
    const digest = writePrivate(arg(argv, "--out"), body);
    return { result: { exported: rows.length, file: arg(argv, "--out"), format, sha256: digest }, audit: { count: rows.length, kind: f.kind || null, filters: Object.keys(f), format, sha256: digest } };
  }
  // Preservation of the administration audit on external storage: a JSON-lines copy with a SHA-256 digest that the operator stores on write-once media.
  if (cmd === "audit-export") {
    const after = Number(arg(argv, "--after") || 0);
    if (!Number.isInteger(after) || after < 0) refuse("USAGE", "--after must be a sequence number");
    const rows = (await c.query("SELECT seq,at,operator,action,outcome,detail,db_user,db_pid,client_addr FROM n0_admin_audit WHERE seq>$1 ORDER BY seq", [after])).rows;
    const digest = writePrivate(arg(argv, "--out"), rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""));
    return { result: { rows: rows.length, last_seq: rows.at(-1)?.seq ?? after, sha256: digest }, audit: { rows: rows.length, after, sha256: digest } };
  }
  if (cmd === "notice-draft") { const r = await tx(() => wa.draftNotice(c, sub, fs.readFileSync(argv[2], "utf8"), op.id)); return { result: r, audit: { notice: r.id, purpose: r.purpose, version: r.version } }; }
  if (cmd === "notice-activate") { const r = await tx(() => wa.activateNotice(c, sub, op.id)); return { result: r, audit: { notice: r.id, purpose: r.purpose, version: r.version } }; }
  if (cmd === "collection") {
    if (!["on", "off"].includes(sub)) refuse("USAGE", "collection on|off");
    const approval = sub === "on" ? arg(argv, "--confirm-founder-approval") : null;
    if (sub === "on" && !approval) refuse("CONFIRMATION_REQUIRED", "opening collection needs --confirm-founder-approval <decision reference> (a release-gate decision of the owner)");
    const open = (await c.query("SELECT n0_admin_set_collection($1,$2) AS v", [sub === "on", approval])).rows[0].v; // audited by the database with the approval reference
    return { result: { waitlist_collection_active: open }, audit: { value: sub } };
  }
  // Erasure on a verified request received outside the subject's manage code (operator, reason code and outcome are audited; the ledger records the reference only).
  if (cmd === "erase") {
    const reason = arg(argv, "--reason"), caseId = arg(argv, "--case"), ref = arg(argv, "--ref"), contactRaw = arg(argv, "--contact");
    if (!REASONS.includes(reason)) refuse("REASON_REQUIRED", `--reason <${REASONS.join("|")}> is required`);
    if (caseId !== undefined && !/^[A-Za-z0-9-]{3,40}$/.test(caseId)) refuse("USAGE", "--case must be a ticket id (3-40 characters A-Z a-z 0-9 -)");
    if (!!ref === !!contactRaw) refuse("USAGE", "exactly one of --ref REFCODE or --contact <e-mail or phone>");
    let where, value;
    if (ref) { if (!/^[A-Z0-9]{8}$/.test(ref)) refuse("USAGE", "invalid reference"); where = "ref_code=$1"; value = ref; }
    else { const k = normalizeContact(contactRaw); if (!k) refuse("USAGE", "invalid contact"); if (!/^[a-f0-9]{64}$/.test(env.TRACKING_LINK_KEY || "")) refuse("CONTACT_HASH_KEY_REQUIRED", "TRACKING_LINK_KEY is required to find a contact"); where = "contact_hash=$1"; value = idHash("WAITLIST:" + k.kind, k.value); }
    wa.setLedger(ledgerOf());
    try {
      const r = await tx(async () => {
        await wa.preparePrivacy(c, { recover: true });
        const { rows: [entry] } = await c.query(`SELECT id,ref_code,erased_at FROM waitlist_entries WHERE ${where} FOR UPDATE`, [value]);
        if (!entry) return null;
        if (!entry.erased_at) await wa.eraseEntry(c, entry, "PLATFORM", { kind: "PLATFORM", id: op.id }, { reason, case: caseId || null, operator: op.name, via: "n0-admin" });
        return entry.ref_code;
      });
      if (!r) refuse("NOT_FOUND", "no matching entry"); // the recovery transaction has committed
      return { result: { erased: true, ref_code: r }, audit: { ref_code: r, reason, case: caseId || null } };
    } finally { wa.setLedger(null); }
  }
  if (cmd === "withdraw-marketing") {
    const ref = arg(argv, "--ref");
    if (!/^[A-Z0-9]{8}$/.test(ref || "")) refuse("USAGE", "withdraw-marketing --ref REFCODE");
    wa.setLedger(ledgerOf());
    try {
      const result = await tx(async () => {
        await wa.preparePrivacy(c, { recover: true });
        const { rows: [entry] } = await c.query("SELECT id,ref_code FROM waitlist_entries WHERE ref_code=$1 AND erased_at IS NULL FOR UPDATE", [ref]);
        if (!entry) return null;
        if (await wa.withdrawMarketing(c, entry, "ADMIN", "PLATFORM"))
          await c.query("INSERT INTO waitlist_events(entry_id,action,actor,actor_id) VALUES($1,'marketing_withdrawn','PLATFORM',$2)", [entry.id, op.id]);
        return { ref_code: ref, marketing_consent: false };
      });
      if (!result) refuse("NOT_FOUND", "no matching, non-erased entry");
      return { result, audit: { ref_code: ref } };
    } finally { wa.setLedger(null); }
  }
  if (cmd === "ledger-rotate") {
    if (!argv.includes("--confirm-key-rotation")) refuse("CONFIRMATION_REQUIRED", "ledger-rotate needs --confirm-key-rotation; the new key must already be the LAST entry of N0_LEDGER_VERIFY_KEYS (with its private seed and the previous one in N0_LEDGER_SIGNING_KEYS)");
    const ledger = ledgerOf();
    if (sub !== ledger.activeKid) refuse("USAGE", `the key to rotate to must be the active key of the configuration (${ledger.activeKid})`);
    const r = await tx(() => ledgeredAppend(c, ledger, null, null, null, { rotate: true }));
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
    try { const r = await runMaintenance(one, { retention: days ? { days: Number(days), statuses } : null, operator: op.name, context: false }); return { result: r, audit: { removed_challenges: r.expired_challenges_removed } }; }
    finally { wa.setLedger(null); }
  }
  if (cmd === "reconcile") { const r = await reconcile(one, ledgerOf(), { context: false, operator: op.name }); return { result: r, audit: r }; }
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
    const l = ledgerFromEnv(env, { sign: false }), ledger = createLedger(l), st = ledger.verify(); const { bound } = await checkBinding(c, st, ledger);
    const rc = (await c.query("SELECT value FROM n0_state WHERE key='reconciled'")).rows[0]?.value;
    ledgerOk = !!rc && rc.seq === st.seq && rc.head === st.head; detail = `seq ${st.seq}; reconciled ${rc ? rc.seq : "never"}; mirror ${bound.mirror ? "required" : "not required"}, ${l.mirrorDir ? "configured" : "not configured"}`;
    const acl = ledgerAclProblems(l); add("ledger", "ledger, checkpoint and mirror are owner-only", acl.length === 0, acl.join("; "));
  } catch (e) { detail = e.code || e.message; }
  add("ledger", "erasure ledger verifies, is bound to this database and reconciled", ledgerOk, detail);
  // The service profile itself: a public deployment must run as production with every mandatory control (Turnstile, edge key, mirror, no OTP sandbox).
  let prof = "";
  try { if (env.NODE_ENV !== "production") throw new Error(`NODE_ENV=${env.NODE_ENV || "(unset)"}`); n0Config(env); prof = "production, all mandatory controls configured"; } catch (e) { prof = e.message; }
  add("profile", "service configuration is the production profile", prof.startsWith("production,"), prof);
  const otp = describe(env); add("approval", "OTP provider configured and confirmed (Founder approval)", otp.ready, otp.ready ? otp.mode : otp.problems.join("; "));
  add("approval", "human verification (Turnstile) configured (Founder decision D13)", !!env.N0_TURNSTILE_SECRET && !env.N0_TURNSTILE_VERIFY_URL, env.N0_TURNSTILE_SECRET ? (env.N0_TURNSTILE_VERIFY_URL ? "synthetic test endpoint" : "configured") : "not configured");
  add("approval", "Turnstile site key configured for the registration page", /^[A-Za-z0-9_-]{8,100}$/.test(env.N0_TURNSTILE_SITE_KEY || ""), env.N0_TURNSTILE_SITE_KEY ? "configured" : "not configured");
  { // the independent verifier (separate process and credential) must answer before any privacy operation can complete
    let reachable = false, detail = "N0_VERIFIER_URL not configured";
    if (env.N0_VERIFIER_URL) { try { await verifierClient(env)(); reachable = true; detail = "verified the ledger and published it"; } catch (e) { detail = e.code || "unreachable"; } }
    add("ledger", "independent ledger verifier reachable (separate process and credential)", reachable, detail);
  }
  add("approval", "edge authentication key configured (trusted ingress)", /^[a-f0-9]{64}$/.test(env.N0_EDGE_KEY || ""), env.N0_EDGE_KEY ? "configured" : "not configured");
  add("approval", "independent ledger mirror configured (Founder decision D14)", !!env.N0_LEDGER_MIRROR_DIR, env.N0_LEDGER_MIRROR_DIR ? "configured" : "not configured");
  const notices = (await c.query("SELECT purpose,version FROM privacy_notices WHERE status='ACTIVE'")).rows;
  add("approval", "processing notice ACTIVE", notices.some((n) => n.purpose === "WAITLIST_PROCESSING"), notices.map((n) => `${n.purpose} v${n.version}`).join(","));
  add("approval", "retention period configured (Founder decision)", !!env.N0_RETENTION_DAYS, env.N0_RETENTION_DAYS ? `${env.N0_RETENTION_DAYS} days` : "not configured");
  const sw = (await c.query("SELECT value FROM platform_settings WHERE key='waitlist_collection_active'")).rows[0]?.value; add("approval", "collection switch OFF until approved", sw === false, `currently ${sw}`);
  return { ok: rows.filter((r) => r.group !== "approval").every((r) => r.ok), checks: rows };
}
module.exports = { run, REASONS };
if (require.main === module) run(process.argv.slice(2)).then((r) => { console.log(JSON.stringify(r, null, 1)); process.exit(r && r.ok === false ? 1 : 0); }, (e) => { console.error(`${e.code || "ERROR"}: ${e.message}`); process.exit(e.code === "DENIED" ? 2 : 1); });
