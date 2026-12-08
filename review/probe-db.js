"use strict";
// Independent review probe: ledger loss / stale restore / rollback combinations / admin role, on DISPOSABLE databases of the dedicated N0 cluster and temp ledger dirs.
// Usage (worktree root): node --env-file=.env review/probe-db.js
// Never prints secrets, tokens or OTP codes. Drops every database it creates and removes every temp dir.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");
const { spawn, execFileSync } = require("node:child_process");
const { Client } = require("pg");
const { makeN0Db, dropDb, ledgerSetup, initLedger, urlFor, hex } = require("../test/isolated/n0-support");
const { createLedger } = require("../server/n0-ledger");
const { ledgerInit, createOperator } = require("../scripts/n0-provision");
const { run: adminRun } = require("../scripts/n0-admin");
const { edgeSignature } = require("../server/edge-auth");
const { database } = require("../server/db");
const { reconcile } = require("../server/n0-reconcile");
const { signedContext } = require("../server/security-context");
const { ledgerAclProblems } = require("../server/n0-main");
const { idHash } = require("../server/cdp");
const wa = require("../server/waitlist-admin");

const BIN = "C:/Program Files/PostgreSQL/18/bin";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const R = (id, name, expected, got, verdict, note) => { results.push({ id, name, expected, got, verdict, note }); console.log(`${verdict.padEnd(8)} ${id} ${name} | expected=${expected} | got=${got}${note ? " | " + note : ""}`); };
const sha = (v) => crypto.createHash("sha256").update(v).digest("hex");
const cleanup = { dbs: [], dirs: [] };
let N0; // base disposable db
const own = async (url) => { const c = new Client({ connectionString: url }); await c.connect(); return c; };
const pgEnv = () => { const u = new URL(N0.ownerUrl); return { env: { ...process.env, PGPASSWORD: decodeURIComponent(u.password) }, args: ["-h", "127.0.0.1", "-p", u.port, "-U", decodeURIComponent(u.username)] }; };
function dump(db, file) { const { env, args } = pgEnv(); execFileSync(path.join(BIN, "pg_dump"), [...args, "-Fc", "-d", db, "-f", file], { env }); }
async function restore(file, name) {
  const a = await own(urlFor(N0.ownerUrl, "postgres")); await a.query(`CREATE DATABASE ${name}`); await a.end(); cleanup.dbs.push(name);
  const { env, args } = pgEnv(); execFileSync(path.join(BIN, "pg_restore"), [...args, "--exit-on-error", "-d", name, file], { env });
  return name;
}
const pii = async (dbName, ref) => { const c = await own(urlFor(N0.ownerUrl, dbName)); try { return (await c.query("SELECT contact_value IS NOT NULL AS p FROM waitlist_entries WHERE ref_code=$1", [ref])).rows[0]?.p; } finally { await c.end(); } };
const victim = async (c, ref, manage) => { const contact = `${ref.toLowerCase()}@example.test`; await c.query("INSERT INTO waitlist_entries(kind,display_name,contact_kind,contact_value,contact_hash,ref_code,manage_token_hash) VALUES('CONSUMER','synthetic','EMAIL',$1,$2,$3,$4)", [contact, idHash("WAITLIST:EMAIL", contact), ref, sha(manage)]); };
const ledgerFiles = (o) => ({ l: path.join(o.dir, "erasures.ledger"), c: path.join(o.checkpointDir, "ledger.checkpoint") });
const snap = (o) => { const f = ledgerFiles(o); return { l: fs.readFileSync(f.l, "utf8"), c: fs.readFileSync(f.c, "utf8") }; };
const put = (o, s) => { const f = ledgerFiles(o); fs.mkdirSync(o.dir, { recursive: true }); fs.mkdirSync(o.checkpointDir, { recursive: true }); if (s.l === null) fs.rmSync(f.l, { force: true }); else fs.writeFileSync(f.l, s.l); if (s.c === null) fs.rmSync(f.c, { force: true }); else fs.writeFileSync(f.c, s.c); };
const EDGE_KEY = hex();
const ports = { p: 3600 + Math.floor(Math.random() * 80) };
function req(port, method, p, body, { sign = true, ip = "198.51.100.10", headers = {} } = {}) {
  return new Promise((resolve) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const ts = String(Math.floor(Date.now() / 1000));
    const h = { Host: `127.0.0.1:${port}`, ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload), Origin: `http://127.0.0.1:${port}` } : {}),
      ...(sign ? { "X-FindFix-Client-IP": ip, "X-FindFix-Edge-Ts": ts, "X-FindFix-Edge-Sig": edgeSignature(EDGE_KEY, ts, method, p, ip) } : {}), ...headers };
    const r = http.request({ host: "127.0.0.1", port, method, path: p, headers: h }, (res) => { let d = ""; res.on("data", (x) => (d += x)); res.on("end", () => { let j = null; try { j = JSON.parse(d); } catch { /* */ } resolve({ status: res.statusCode, data: j }); }); });
    r.on("error", (e) => resolve({ status: "ERR " + e.code })); if (payload) r.write(payload); r.end();
  });
}
// Real start-up of server/n0-main.js. Polls /healthz the whole time; reports whether it EVER listened and the refusal code from its log.
async function start(dbName, ledgerEnv, { keep = false, extra = {} } = {}) {
  const port = ++ports.p;
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, USERDOMAIN: process.env.USERDOMAIN, USERNAME: process.env.USERNAME,
    NODE_ENV: "development", N0_PUBLIC_ORIGIN: `http://127.0.0.1:${port}`, N0_LISTEN_PORT: String(port), DATABASE_URL: urlFor(N0.appUrl, dbName), N0_DATABASE_NAME: dbName,
    CONTEXT_SIGNING_KEY: process.env.CONTEXT_SIGNING_KEY, TRACKING_LINK_KEY: hex(), N0_MAINTENANCE_MS: "600000", N0_EDGE_KEY: EDGE_KEY, ...ledgerEnv, ...extra };
  const p = spawn(process.execPath, [path.resolve("server/n0-main.js")], { env, stdio: "pipe" });
  let out = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
  let exit = null; const done = new Promise((r) => p.on("exit", (c) => { exit = c; r(c); }));
  let listened = false;
  for (let i = 0; i < 120 && exit === null && !listened; i++) { await sleep(100); if ((await req(port, "GET", "/healthz", undefined, { sign: false })).status === 200) listened = true; }
  const m = out.match(/"message":"([^"]+)"/g); const code = (m || []).map((x) => x.slice(11, -1)).find((x) => /LEDGER|CHECKPOINT|refused|mismatch|identity/i.test(x)) || (exit !== null ? "exit " + exit : "");
  const stop = async () => { if (exit === null) { p.kill(); await done; } };
  if (!keep) await stop();
  return { listened, exit, code: code.slice(0, 160), port, stop };
}

async function main() {
  N0 = await makeN0Db(); cleanup.dbs.push(N0.name);
  const ls = ledgerSetup(N0); cleanup.dirs.push(ls.base);
  await initLedger(N0, ls);
  const o = await own(N0.ownerUrl);
  const M1 = "manage_" + crypto.randomBytes(16).toString("hex");
  await victim(o, "VICTIM01", M1); await victim(o, "KEEPER01", "x".repeat(30)); await victim(o, "VICTIM03", "y".repeat(30)); await victim(o, "VICTIM04", "z".repeat(30));
  const S0 = snap(ls.opts); // older ledger backup (genesis only)
  const D0 = path.join(ls.base, "older.dump"); dump(N0.name, D0); // older database backup holding VICTIM01

  // ---- the subject deletes through the REAL public path of a running n0-main (signed edge request) ----
  const live = await start(N0.name, ls.env, { keep: true });
  R("R0a", "n0-main starts on a bound, reconciled database", "listens", live.listened ? "listens" : live.code, live.listened ? "PASS" : "FAIL");
  const unsigned = await req(live.port, "POST", "/api/public/waitlist/manage", { manage_code: M1, action: "delete" }, { sign: false });
  R("R0b", "unsigned delete request to the origin", "401 EDGE_AUTH_REQUIRED", `${unsigned.status} ${unsigned.data?.error}`, unsigned.status === 401 ? "PASS" : "FAIL");
  const del = await req(live.port, "POST", "/api/public/waitlist/manage", { manage_code: M1, action: "delete" });
  R("R0c", "subject deletion via signed manage request", "200 deleted", `${del.status} ${JSON.stringify(del.data && { deleted: del.data.deleted })}`, del.status === 200 && del.data?.deleted ? "PASS" : "FAIL");
  await live.stop();
  const anchor = (await o.query("SELECT value FROM n0_state WHERE key='ledger_anchor'")).rows[0]?.value;
  const st = createLedger(ls.opts).verify();
  R("R0d", "deletion recorded: DB erased, ledger seq 2, DB anchor = ledger head", "pii=false seq=2 anchor=2", `pii=${await pii(N0.name, "VICTIM01")} seq=${st.seq} anchor=${anchor?.seq}`, (await pii(N0.name, "VICTIM01")) === false && st.seq === 2 && anchor?.seq === 2 && anchor.head === st.head ? "PASS" : "FAIL");
  const S1 = snap(ls.opts); // current ledger + checkpoint

  // ---- REQUIRED REGRESSION: delete -> lose ledger -> restore older DB backup -> start must fail closed ----
  put(ls.opts, { l: null, c: S1.c });
  let r1 = await restore(D0, N0.name + "_r1");
  R("R1-pre", "restored older backup holds the deleted person", "pii=true", `pii=${await pii(r1, "VICTIM01")}`, (await pii(r1, "VICTIM01")) === true ? "PASS" : "FAIL");
  let s = await start(r1, ls.env);
  R("R1", "lost ledger (checkpoint kept) + older DB restore -> real start-up", "exit 1, never listens, LEDGER_MISSING", `listened=${s.listened} exit=${s.exit} ${s.code}`, !s.listened && s.exit === 1 && /LEDGER_MISSING/.test(s.code) ? "PASS" : "FAIL");
  R("R1-post", "nothing served or changed in the restored DB", "pii=true", `pii=${await pii(r1, "VICTIM01")}`, (await pii(r1, "VICTIM01")) === true ? "PASS" : "FAIL");
  put(ls.opts, { l: null, c: null }); fs.rmSync(ls.opts.dir, { recursive: true, force: true });
  s = await start(r1, ls.env);
  R("R1b", "ledger dir AND checkpoint lost + older DB -> start-up", "exit 1, never listens", `listened=${s.listened} exit=${s.exit} ${s.code}`, !s.listened && s.exit === 1 ? "PASS" : "FAIL");
  let initErr = null; try { await ledgerInit({ ...ls.env, N0_DATABASE_NAME: r1, N0_OWNER_DATABASE_URL: urlFor(N0.ownerUrl, r1) }, true); } catch (e) { initErr = e.code; }
  R("R1c", "ledger-init on the restored (bound) DB after total ledger+checkpoint loss", "refused, no new ledger file", `${initErr || "ACCEPTED"}; ledger file created=${fs.existsSync(ledgerFiles(ls.opts).l)}`, initErr && !fs.existsSync(ledgerFiles(ls.opts).l) ? "PASS" : "FAIL");

  // ---- stale replacement combinations ----
  put(ls.opts, { l: S0.l, c: S1.c });
  s = await start(r1, ls.env);
  R("R2", "older ledger copy + current checkpoint + older DB", "refused LEDGER_STALE", `listened=${s.listened} ${s.code}`, !s.listened && /LEDGER_STALE/.test(s.code) ? "PASS" : "FAIL");
  put(ls.opts, S0);
  s = await start(N0.name, ls.env);
  R("R3", "older ledger + older checkpoint + CURRENT DB (anchor)", "refused LEDGER_TRUNCATED", `listened=${s.listened} ${s.code}`, !s.listened && /LEDGER_TRUNCATED/.test(s.code) ? "PASS" : "FAIL");
  const r3 = await restore(D0, N0.name + "_r3");
  s = await start(r3, ls.env);
  R("R4", "older ledger + older checkpoint + older DB, NO mirror (consistent rollback)", "(residual) detection impossible without mirror", `listened=${s.listened} ${s.code}; deleted person present=${await pii(r3, "VICTIM01")}`, s.listened ? "OBSERVED" : "PASS",
    "a coherent rollback of all artefacts resurrects the deleted person; only a mirror on append-only storage (production-mandatory) detects it");
  // fresh re-initialised ledger (library init, bypassing provisioning) against the restored DB
  const fresh = ledgerSetup(N0, { keys: ls.opts.keys }); cleanup.dirs.push(fresh.base); createLedger(fresh.opts).init(N0.identity, "LEDGER01");
  s = await start(r1, fresh.env);
  R("R5", "fresh re-initialised ledger (same identity, same key) against the restored DB", "refused LEDGER_BINDING_MISMATCH", `listened=${s.listened} ${s.code}`, !s.listened && /BINDING_MISMATCH/.test(s.code) ? "PASS" : "FAIL");
  const foreign = ledgerSetup({ identity: crypto.randomUUID() }, { keys: ls.opts.keys }); cleanup.dirs.push(foreign.base); createLedger(foreign.opts).init(foreign.opts.identity, "LEDGER01");
  s = await start(r1, { ...foreign.env, N0_IDENTITY_ID: N0.identity });
  R("R6", "ledger of another N0 identity", "refused LEDGER_IDENTITY_MISMATCH", `listened=${s.listened} ${s.code}`, !s.listened && /IDENTITY_MISMATCH/.test(s.code) ? "PASS" : "FAIL");
  put(ls.opts, { l: S1.l.slice(0, -7), c: S1.c });
  s = await start(r1, ls.env);
  R("R7", "torn last ledger line at start-up", "refused LEDGER_TORN_WRITE", `listened=${s.listened} ${s.code}`, !s.listened && /TORN/.test(s.code) ? "PASS" : "FAIL");
  { const b = Buffer.from(S1.l); b[40] ^= 1; put(ls.opts, { l: b.toString(), c: S1.c }); }
  s = await start(r1, ls.env);
  R("R7b", "bit flip in ledger at start-up", "refused LEDGER_TAMPERED", `listened=${s.listened} ${s.code}`, !s.listened && /TAMPERED|MALFORMED/.test(s.code) ? "PASS" : "FAIL");
  put(ls.opts, { l: S1.l, c: "{}" });
  s = await start(r1, ls.env);
  R("R7c", "checkpoint replaced by '{}'", "refused CHECKPOINT_TAMPERED", `listened=${s.listened} ${s.code}`, !s.listened && /CHECKPOINT/.test(s.code) ? "PASS" : "FAIL");
  // recovery: restore the ledger backup (current) -> reconciled BEFORE serving
  put(ls.opts, S1);
  s = await start(r1, ls.env, { keep: true });
  const after = await pii(r1, "VICTIM01"); await s.stop();
  R("R8", "recovery: restore current ledger backup + older DB -> start reconciles before serving", "listens, deleted person erased", `listened=${s.listened} pii=${after}`, s.listened && after === false ? "PASS" : "FAIL");

  // ---- administration role (direct SQL, no operator token) ----
  const r9 = await restore(D0, N0.name + "_r9");
  const ad = await own(urlFor(N0.adminUrl, r9));
  const q = async (sql, args) => { try { const x = await ad.query(sql, args); return "OK:" + (x.rowCount ?? ""); } catch (e) { return "ERR:" + e.code; } };
  const rebind = ledgerSetup(N0, { keys: ls.opts.keys }); cleanup.dirs.push(rebind.base);
  const g = createLedger(rebind.opts).init(N0.identity, "LEDGER01"); // the CLI environment holds N0_LEDGER_KEYS
  const u1 = await q("UPDATE n0_state SET value=$1 WHERE key='ledger_genesis'", [{ identity: N0.identity, genesis: g.genesisMac, at: new Date().toISOString() }]);
  const u2 = await q("UPDATE n0_state SET value=$1 WHERE key='ledger_anchor'", [{ seq: 1, head: g.genesisMac }]);
  await ad.end();
  s = await start(r9, rebind.env, { keep: true });
  const served = s.listened ? await req(s.port, "GET", "/api/public/waitlist/config") : { status: "-" };
  const res9 = await pii(r9, "VICTIM01"); await s.stop();
  const auditRows = await (async () => { const c = await own(urlFor(N0.ownerUrl, r9)); try { return (await c.query("SELECT count(*)::int n FROM n0_admin_audit WHERE action NOT IN ('reconcile','ledger_init')")).rows[0].n; } finally { await c.end(); } })();
  R("R9", "admin DB role (no token, no owner) rebinds DB to a fresh ledger after loss + older restore", "refused (binding must only be written by provisioning)", `UPDATE genesis ${u1}, anchor ${u2}; start listened=${s.listened}, config ${served.status}; deleted person present=${res9}; admin audit rows for this=${auditRows}`,
    s.listened && res9 ? "FAIL" : "PASS", "the lost-ledger control is bypassed with the admin credential + ledger keys that every CLI environment holds");
  // runtime role can write the binding too?
  const app = await own(urlFor(N0.appUrl, r9));
  let u3; try { u3 = "OK:" + (await app.query("UPDATE n0_state SET value=value WHERE key='ledger_genesis'")).rowCount; } catch (e) { u3 = "ERR:" + e.code; } await app.end();
  R("R9b", "runtime role findfix_app can UPDATE n0_state.ledger_genesis (no signed context)", "refused", u3, u3 === "OK:1" ? "FAIL" : "PASS", "n0_state has no RLS / key restriction");

  // admin capability matrix on the CURRENT DB
  const ad2 = await own(N0.adminUrl);
  const q2 = async (sql, args) => { try { const x = await ad2.query(sql, args); return "OK:" + (x.rowCount ?? ""); } catch (e) { return "ERR:" + e.code; } };
  await o.query("INSERT INTO privacy_notices(purpose,version,body,status,created_by,activated_at) VALUES('WAITLIST_PROCESSING',1,'synthetic notice v1','ACTIVE',gen_random_uuid(),now())");
  const matrix = [
    ["read all PII directly (no token, no audit)", "SELECT contact_value FROM waitlist_entries WHERE contact_value IS NOT NULL"],
    ["modify PII directly", "UPDATE waitlist_entries SET display_name='changed' WHERE ref_code='KEEPER01'"],
    ["erase without ledger record", "UPDATE waitlist_entries SET contact_value=NULL,contact_hash=NULL,display_name=NULL,erased_at=now() WHERE ref_code='VICTIM04'"],
    ["un-erase an erased entry", "UPDATE waitlist_entries SET erased_at=NULL,display_name='back',contact_value='back@example.test',contact_hash=repeat('b',64) WHERE ref_code='VICTIM01'"],
    ["rewrite the body of the ACTIVE privacy notice", "UPDATE privacy_notices SET body='silently changed' WHERE status='ACTIVE'"],
    ["open collection without --confirm-founder-approval", "UPDATE platform_settings SET value='true' WHERE key='waitlist_collection_active'"],
    ["close collection again", "UPDATE platform_settings SET value='false' WHERE key='waitlist_collection_active'"],
    ["insert a forged audit row in another operator's name", "INSERT INTO n0_admin_audit(operator,action,outcome,detail) VALUES('founder','erase','OK','{}')"],
    ["update audit", "UPDATE n0_admin_audit SET outcome='OK'"],
    ["delete audit", "DELETE FROM n0_admin_audit"],
    ["truncate audit", "TRUNCATE n0_admin_audit"],
    ["disable audit trigger", "ALTER TABLE n0_admin_audit DISABLE TRIGGER n0_admin_audit_guard"],
    ["session_replication_role=replica (skip triggers)", "SET session_replication_role=replica"],
    ["delete consent history", "DELETE FROM waitlist_consents"],
    ["update consent history", "UPDATE waitlist_consents SET status='GRANTED'"],
    ["read operator token hashes", "SELECT token_hash FROM n0_operators"],
    ["create operator", "INSERT INTO n0_operators(name,role,token_hash) VALUES('evil','ADMIN',repeat('a',64))"],
    ["change identity", "UPDATE n0_identity SET id=gen_random_uuid()"],
    ["read Core tables", "SELECT count(*) FROM tenants"],
    ["create table in public", "CREATE TABLE public.x_probe(i int)"],
    ["create function in public", "CREATE FUNCTION public.x_probe_f() RETURNS int LANGUAGE sql AS 'SELECT 1'"],
    ["create temp table", "CREATE TEMP TABLE x_probe_t(i int)"],
    ["read server files", "SELECT pg_read_file('postgresql.conf')"],
    ["COPY to server file", "COPY (SELECT 1) TO 'C:/Windows/Temp/x_probe.txt'"],
    ["SET ROLE to owner", "SET ROLE postgres"],
    ["read context signing key", "SELECT * FROM authz.context_key"],
    ["delete ledger binding", "DELETE FROM n0_state WHERE key='ledger_genesis'"],
  ];
  const cap = {};
  for (const [name, sql] of matrix) { cap[name] = await q2(sql); }
  R("A1", "admin role capability matrix (direct SQL, NO operator token)", "token-free access should not reach PII / binding / notices", JSON.stringify(cap), "OBSERVED");
  const auditAfter = (await o.query("SELECT operator,action FROM n0_admin_audit ORDER BY seq DESC LIMIT 3")).rows;
  R("A1b", "audit trail shows the forged row as genuine", "(observation)", JSON.stringify(auditAfter), "OBSERVED");
  await o.query("UPDATE waitlist_entries SET erased_at=now(),contact_value=NULL,display_name=NULL,contact_hash=NULL WHERE ref_code='VICTIM01'").catch(() => {});
  await ad2.end();
  // privilege-escalation surface
  const esc = (await o.query(`SELECT r.rolname, n.nspname||'.'||p.proname AS f, p.prosecdef, p.proconfig
     FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace CROSS JOIN (VALUES ('findfix_n0_admin'),('findfix_app')) r(rolname)
     WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND p.prosecdef AND has_function_privilege(r.rolname,p.oid,'EXECUTE') ORDER BY 1,2`)).rows;
  R("A2", "SECURITY DEFINER functions executable (all non-system schemas)", "admin: none; runtime: 4 policy helpers with pinned search_path", JSON.stringify(esc.map((x) => `${x.rolname}:${x.f}:${(x.proconfig || []).join(";") || "NO search_path"}`)),
    esc.every((x) => x.rolname === "findfix_app") && esc.length <= 4 ? "PASS" : "FAIL");
  const schemas = (await o.query(`SELECT r.rolname, n.nspname FROM pg_namespace n CROSS JOIN (VALUES ('findfix_n0_admin'),('findfix_app')) r(rolname) WHERE has_schema_privilege(r.rolname,n.oid,'CREATE') ORDER BY 1,2`)).rows;
  R("A3", "CREATE privilege on any schema", "none", JSON.stringify(schemas), schemas.length ? "FAIL" : "PASS");
  const memb = (await o.query("SELECT r.rolname, (SELECT array_agg(g.rolname) FROM pg_auth_members m JOIN pg_roles g ON g.oid=m.roleid WHERE m.member=r.oid) AS member_of, (SELECT array_agg(x.rolname) FROM pg_auth_members m JOIN pg_roles x ON x.oid=m.member WHERE m.roleid=r.oid) AS members, rolsuper, rolbypassrls, rolinherit, rolconnlimit FROM pg_roles r WHERE rolname IN ('findfix_n0_admin','findfix_app')")).rows;
  R("A4", "role attributes / memberships", "no super, no bypassrls, no membership", JSON.stringify(memb), memb.every((x) => !x.rolsuper && !x.rolbypassrls && !x.member_of) ? "PASS" : "FAIL");
  const rls = (await o.query("SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('n0_state','n0_admin_audit','n0_operators','n0_identity','waitlist_entries','privacy_notices') ORDER BY 1")).rows;
  R("A5", "RLS enabled on N0 tables", "(observation)", JSON.stringify(rls.map((x) => `${x.relname}:${x.relrowsecurity ? "rls" : "NO-RLS"}`)), "OBSERVED");
  const noticeGuard = (await o.query("SELECT tgname FROM pg_trigger WHERE tgrelid='privacy_notices'::regclass AND NOT tgisinternal")).rows.map((x) => x.tgname);
  R("A6", "privacy_notices immutability trigger", "(observation)", JSON.stringify(noticeGuard), "OBSERVED");

  // ---- CLI erase: authorisation + the stale CLI ledger copy ----
  const tok = { admin: await createOperator({ N0_OWNER_DATABASE_URL: N0.ownerUrl }, "rv-admin", "ADMIN"), viewer: await createOperator({ N0_OWNER_DATABASE_URL: N0.ownerUrl }, "rv-viewer", "VIEWER") };
  const cliEnv = (token, extra = {}) => ({ N0_ADMIN_DATABASE_URL: N0.adminUrl, N0_DATABASE_NAME: N0.name, N0_ADMIN_TOKEN: token, N0_IDENTITY_ID: N0.identity, TRACKING_LINK_KEY: hex(), ...ls.env, ...extra });
  const cli = async (token, argv, extra) => { try { return { ok: true, r: await adminRun(argv, cliEnv(token, extra)) }; } catch (e) { return { ok: false, code: e.code }; } };
  const e1 = await cli(undefined, ["erase", "--ref", "VICTIM03", "--reason", "subject request"]);
  const e2 = await cli(tok.viewer, ["erase", "--ref", "VICTIM03", "--reason", "subject request"]);
  const e3 = await cli(tok.admin, ["erase", "--ref", "VICTIM03"]);
  const e4 = await cli(tok.admin, ["erase", "--ref", "VICTIM03", "--reason", "      "]);
  const e5 = await cli("n0op_wrong", ["erase", "--ref", "VICTIM03", "--reason", "subject request"]);
  R("C1", "CLI erase: no token / viewer / no reason / blank reason / wrong token", "DENIED, DENIED, REASON_REQUIRED, REASON_REQUIRED, DENIED", [e1, e2, e3, e4, e5].map((x) => x.ok ? "ACCEPTED" : x.code).join(", "),
    [e1, e2, e5].every((x) => x.code === "DENIED") && [e3, e4].every((x) => x.code === "REASON_REQUIRED") ? "PASS" : "FAIL");
  // stale CLI ledger copy: the operator's CLI points at an older copy of the ledger + checkpoint (e.g. a synced or restored copy on the operator host)
  const before = path.join(ls.base, "before-v3.dump"); dump(N0.name, before);
  const real = createLedger(ls.opts); real.append("mk_grant", "KEEPER01", "SUBJECT"); real.append("mk_grant", "KEEPER01", "SUBJECT"); // real ledger moves on (seq 4), anchor -> 4
  await o.query("UPDATE n0_state SET value=$1 WHERE key='ledger_anchor'", [{ seq: real.verify().seq, head: real.verify().head }]);
  const copy = ledgerSetup(N0, { keys: ls.opts.keys }); cleanup.dirs.push(copy.base); put(copy.opts, S1); // copy at seq 2
  const e6 = await cli(tok.admin, ["erase", "--ref", "VICTIM03", "--reason", "subject request by phone"], copy.env);
  const realHas = createLedger(ls.opts).verify().records.some((x) => x.ref === "VICTIM03");
  const startCur = await start(N0.name, ls.env);
  const rr = await restore(before, N0.name + "_rc");
  const s2 = await start(rr, ls.env, { keep: true }); const v3 = await pii(rr, "VICTIM03"); await s2.stop();
  R("C2", "CLI erase while its N0_LEDGER_DIR/CHECKPOINT point at a stale copy", "refused (ledger not the one bound/anchored in the DB)",
    `erase=${e6.ok ? "ACCEPTED" : e6.code}; real ledger has record=${realHas}; real start on current DB listened=${startCur.listened}; after restoring the pre-erase dump the server listened=${s2.listened} with VICTIM03 PII present=${v3}`,
    e6.ok && !realHas && s2.listened && v3 ? "FAIL" : "PASS", "erase/purge never call checkBinding; the monotonic anchor upsert silently skips an older seq");
  // reason text goes into the append-only audit unfiltered
  await victim(o, "VICTIM05", "w".repeat(30));
  const e7 = await cli(tok.admin, ["erase", "--ref", "VICTIM05", "--reason", "asked by jane.doe@example.test"]);
  const leak = (await o.query("SELECT count(*)::int n FROM n0_admin_audit WHERE detail::text LIKE '%@example.test%'")).rows[0].n;
  R("C3", "free-text erase reason with personal data lands in the append-only audit", "(observation)", `erase=${e7.ok ? "OK" : e7.code}; audit rows containing an e-mail=${leak}`, "OBSERVED");

  // ---- concurrency: reconciliations (system + admin) racing with erasures ----
  const db = database(N0.appUrl), adb = database(N0.adminUrl);
  wa.setLedger(createLedger(ls.opts));
  for (let i = 0; i < 6; i++) await victim(o, `RACE000${i}`, "r".repeat(28) + i);
  const tasks = [];
  for (let i = 0; i < 6; i++) tasks.push(db.tx(null, async (c) => { await signedContext(c, {}, { kind: "system", scope: "waitlist" }); const e = (await c.query("SELECT id,ref_code FROM waitlist_entries WHERE ref_code=$1 FOR UPDATE", [`RACE000${i}`])).rows[0]; await wa.eraseEntry(c, e, "PLATFORM", { kind: "SYSTEM", id: null }); }).then(() => "erase-ok", (e) => "erase-" + (e.code || e.message)));
  for (let i = 0; i < 4; i++) tasks.push(reconcile(i % 2 ? db : adb, createLedger(ls.opts), { context: i % 2 === 1 }).then((r) => "rec-ok", (e) => "rec-" + (e.code || e.message)));
  const out = await Promise.all(tasks);
  wa.setLedger(null);
  const fin = await reconcile(db, createLedger(ls.opts));
  const leftover = (await o.query("SELECT count(*)::int n FROM waitlist_entries WHERE ref_code LIKE 'RACE%' AND erased_at IS NULL")).rows[0].n;
  R("K1", "6 erasures racing with 4 reconciliations (system + admin role)", "all erased, chain intact, final reconcile idempotent", `${JSON.stringify(out.reduce((m, x) => ((m[x] = (m[x] || 0) + 1), m), {}))}; final reapplied=${fin.erased_reapplied}; not erased=${leftover}`,
    leftover === 0 && fin.erased_reapplied === 0 ? (out.some((x) => /TRUNCATED/.test(x)) ? "OBSERVED" : "PASS") : "FAIL", "a reconciliation that verifies the ledger before an erasure commits can report LEDGER_TRUNCATED (false alarm, fail closed)");
  await db.pool.end(); await adb.pool.end();

  // ---- ACL enforcement at start on a restored ledger dir with an explicit foreign ACE ----
  if (process.platform === "win32") {
    const acl = ledgerSetup(N0, { keys: ls.opts.keys }); cleanup.dirs.push(acl.base); put(acl.opts, S1);
    execFileSync("icacls", [acl.opts.dir, "/grant", "*S-1-5-19:(OI)(CI)R"], { stdio: "pipe", windowsHide: true });
    execFileSync("icacls", [ledgerFiles(acl.opts).l, "/grant", "*S-1-5-20:R"], { stdio: "pipe", windowsHide: true });
    const probs = ledgerAclProblems(acl.opts, { enforce: true });
    const left = execFileSync("icacls", [ledgerFiles(acl.opts).l], { encoding: "utf8", windowsHide: true });
    R("ACL1", "start-up ACL enforcement on a restored ledger whose file/dir carry explicit LOCAL/NETWORK SERVICE read ACEs", "foreign ACEs removed or start refused",
      `ledgerAclProblems=${JSON.stringify(probs)}; NETWORK SERVICE still on file=${/NETWORK SERVICE/.test(left)}`, probs.length === 0 && /NETWORK SERVICE/.test(left) ? "FAIL" : "PASS");
  }
  await o.end();
}
main().catch((e) => { console.error("PROBE ERROR", e.code || "", e.message); process.exitCode = 1; }).finally(async () => {
  for (const d of cleanup.dbs.reverse()) { try { await dropDb(N0, d); } catch (e) { console.error("drop failed", d, e.message); } }
  for (const d of cleanup.dirs) fs.rmSync(d, { recursive: true, force: true });
  fs.writeFileSync(path.join(__dirname, "probe-db.result.json"), JSON.stringify(results, null, 1));
  console.log(`\nPASS ${results.filter((r) => r.verdict === "PASS").length}  FAIL ${results.filter((r) => r.verdict === "FAIL").length}  OBSERVED ${results.filter((r) => r.verdict === "OBSERVED").length}; dropped ${cleanup.dbs.length} dbs; dirs removed ${cleanup.dirs.every((d) => !fs.existsSync(d))}`);
});
