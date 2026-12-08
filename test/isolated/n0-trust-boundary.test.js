"use strict";
// FINDFIX-N0-TRUST-BOUNDARY-001: regressions for the nine probes of the independent review that FAILED at 499b92a (review/N0_INDEPENDENT_REVIEW.md, review/probe-*.js).
//   R9 / R9b  ledger binding rewritten by the administration or runtime role after ledger loss + older restore      -> refused by the database; start-up stays closed
//   C2        CLI erasure against a stale ledger copy                                                                 -> refused; nothing erased; the real ledger unchanged
//   X1        erasure by the administration credential without a ledger record                                       -> refused by the database
//   X2        a holder of the signing key rebuilds a lost genesis                                                     -> impossible (secret nonce); start-up stays closed
//   H3 / H4 / ACL1  foreign explicit ACEs on a restored ledger survive / are not detected / start-up accepts them      -> removed and detected by SID
//   CFG14     public https origin started with NODE_ENV=development and no production controls                       -> refused (test/n0-config.test.js)
// Synthetic data, disposable databases on the dedicated N0 cluster, temp directories.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn, execFileSync } = require("node:child_process");
const { Client } = require("pg");
const { createOperator } = require("../../scripts/n0-provision");
const { run: adminRun } = require("../../scripts/n0-admin");
const { database } = require("../../server/db");
const { createLedger } = require("../../server/n0-ledger");
const { reconcile } = require("../../server/n0-reconcile");
const { ledgerFromEnv } = require("../../server/n0-config");
const { signedContext } = require("../../server/security-context");
const { isolationProblems } = require("../../server/n0-privileges");
const { ledgerAclProblems } = require("../../server/n0-main");
const { aclProblems, secureDir, userSid } = require("../../server/fs-secure");
const { idHash } = require("../../server/cdp");
const wa = require("../../server/waitlist-admin");
const { hex, urlFor, makeN0Db, dropDb, ledgerSetup, initLedger, appendAtHead } = require("./n0-support");

const BIN = process.env.PG_BIN || "C:/Program Files/PostgreSQL/18/bin";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const connect = async (url) => { const c = new Client({ connectionString: url }); await c.connect(); return c; };
const pgTools = (n0) => { const u = new URL(n0.ownerUrl); return { env: { ...process.env, PGPASSWORD: decodeURIComponent(u.password) }, args: ["-h", "127.0.0.1", "-p", u.port, "-U", decodeURIComponent(u.username)] }; };
const dump = (n0, db, file) => { const t = pgTools(n0); execFileSync(path.join(BIN, "pg_dump"), [...t.args, "-Fc", "-d", db, "-f", file], { env: t.env }); };
async function restore(n0, file, name) {
  const a = await connect(urlFor(n0.ownerUrl, "postgres")); await a.query(`CREATE DATABASE ${name}`); await a.end();
  const t = pgTools(n0); execFileSync(path.join(BIN, "pg_restore"), [...t.args, "--exit-on-error", "-d", name, file], { env: t.env });
}
const victim = async (o, ref) => { const contact = `${ref.toLowerCase()}@example.test`; await o.query("INSERT INTO waitlist_entries(kind,display_name,contact_kind,contact_value,contact_hash,ref_code,manage_token_hash) VALUES('CONSUMER','synthetic','EMAIL',$1,$2,$3,$4)", [contact, idHash("WAITLIST:EMAIL", contact), ref, hex()]); };
const pii = async (o, ref) => (await o.query("SELECT contact_value IS NOT NULL AS p FROM waitlist_entries WHERE ref_code=$1", [ref])).rows[0]?.p;
const eraseAsSystem = (db, ref) => db.tx(null, async (c) => { await signedContext(c, {}, { kind: "system", scope: "waitlist" }); const e = (await c.query("SELECT id,ref_code FROM waitlist_entries WHERE ref_code=$1 FOR UPDATE", [ref])).rows[0]; await wa.eraseEntry(c, e, "PLATFORM", { kind: "SYSTEM", id: null }); });
const sqlErr = async (c, sql, args) => { try { const r = await c.query(sql, args); return `OK:${r.rowCount}`; } catch (e) { return /^[A-Z][A-Z0-9_]+$/.test(e.message) ? e.message : e.code; } };
function startN0(n0, db, ledgerEnv) {
  const port = 3800 + Math.floor(Math.random() * 150);
  const p = spawn(process.execPath, [path.resolve("server/n0-main.js")], { stdio: "pipe", env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, USERDOMAIN: process.env.USERDOMAIN, USERNAME: process.env.USERNAME,
    NODE_ENV: "development", N0_PUBLIC_ORIGIN: `http://127.0.0.1:${port}`, N0_LISTEN_PORT: String(port), DATABASE_URL: urlFor(n0.appUrl, db), N0_DATABASE_NAME: db, CONTEXT_SIGNING_KEY: process.env.CONTEXT_SIGNING_KEY,
    TRACKING_LINK_KEY: hex(), N0_MAINTENANCE_MS: "600000", ...ledgerEnv } });
  p.out = ""; p.stdout.on("data", (d) => (p.out += d)); p.stderr.on("data", (d) => (p.out += d)); p.done = new Promise((r) => p.on("exit", (c) => r(c)));
  p.listened = async () => { for (let i = 0; i < 60; i++) { const s = await new Promise((r) => { const q = http.get({ host: "127.0.0.1", port, path: "/healthz" }, (res) => { res.resume(); r(res.statusCode); }); q.on("error", () => r(0)); }); if (s === 200) return true; if (p.exitCode !== null) return false; await sleep(150); } return false; };
  return p;
}
const refusedWith = async (p, code) => { assert.equal(await p.listened(), false, p.out); assert.equal(await Promise.race([p.done, sleep(10000).then(() => "RUNNING")]), 1); assert.equal(p.out.includes(code), true, p.out); };

test("R9 / R9b: after ledger loss and an older restore, neither the administration nor the runtime role can rebind the database; a re-initialised ledger never starts", async () => {
  const n0 = await makeN0Db(), ls = ledgerSetup(n0); await initLedger(n0, ls);
  const o = await connect(n0.ownerUrl), db = database(n0.appUrl), restored = n0.name + "_r9";
  const token = await createOperator({ N0_OWNER_DATABASE_URL: n0.ownerUrl }, "ops-admin", "ADMIN");
  wa.setLedger(createLedger(ls.opts));
  try {
    await victim(o, "VICTIM01"); const older = path.join(ls.base, "older.dump"); dump(n0, n0.name, older);
    await eraseAsSystem(db, "VICTIM01"); assert.equal(await pii(o, "VICTIM01"), false);
    fs.rmSync(ls.opts.dir, { recursive: true }); fs.rmSync(ls.opts.checkpointDir, { recursive: true }); // ledger AND checkpoint lost
    await restore(n0, older, restored);
    // the attacker's fresh ledger (same identity, same signing key: every ADMIN host holds it)
    const fresh = ledgerSetup(n0, { pairs: ls.pairs }), g = createLedger(fresh.opts).init(n0.identity);
    const binding = { identity: n0.identity, genesis: g.genesisSig, mirror: false };
    const ad = await connect(urlFor(n0.adminUrl, restored)), app = await connect(urlFor(n0.appUrl, restored)), ro = await connect(urlFor(n0.ownerUrl, restored));
    try {
      // administration role, without and with an operator session
      assert.equal(await sqlErr(ad, "UPDATE n0_state SET value=$1 WHERE key='ledger_genesis'", [binding]), "42501");
      assert.equal(await sqlErr(ad, "DELETE FROM n0_state WHERE key='ledger_genesis'"), "42501");
      assert.ok((await ad.query("SELECT n0_admin_login($1,'probe') AS s", [token])).rows[0].s, "operator session opened");
      assert.equal(await sqlErr(ad, "UPDATE n0_state SET value=$1 WHERE key='ledger_genesis'", [binding]), "42501", "a session grants no write on the binding");
      assert.equal(await sqlErr(ad, "INSERT INTO n0_state(key,value) VALUES('ledger_anchor',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [{ seq: 1, head: g.genesisSig }]), "42501");
      // runtime role (R9b), with and without the signed context
      assert.equal(await sqlErr(app, "UPDATE n0_state SET value=value WHERE key='ledger_genesis'"), "42501");
      await app.query("BEGIN"); await signedContext(app, {}, { kind: "system", scope: "waitlist" });
      assert.equal(await sqlErr(app, "UPDATE n0_state SET value=value WHERE key='ledger_anchor'"), "42501"); await app.query("ROLLBACK");
      await app.query("BEGIN"); await signedContext(app, {}, { kind: "system", scope: "waitlist" });
      assert.equal(await sqlErr(app, "SELECT n0_advance_anchor(1,$1,$2,'erase','VICTIM01')", ["0".repeat(128), g.genesisSig]), "N0_ANCHOR_CONFLICT", "the anchor only advances by one chained record");
      await app.query("ROLLBACK");
      // even the owner cannot rewrite or delete the binding through SQL (the database owner remains the root of trust)
      assert.equal(await sqlErr(ro, "UPDATE n0_state SET value=$1 WHERE key='ledger_genesis'", [binding]), "N0_LEDGER_BINDING_IMMUTABLE");
      assert.equal(await sqlErr(ro, "DELETE FROM n0_state WHERE key='ledger_genesis'"), "N0_LEDGER_BINDING_IMMUTABLE");
      assert.equal(await sqlErr(ro, "TRUNCATE n0_state"), "N0_TRUNCATE_FORBIDDEN");
      assert.equal(await sqlErr(ro, "UPDATE n0_state SET value=jsonb_build_object('seq',1,'head',value->>'head') WHERE key='ledger_anchor'"), "N0_ANCHOR_NOT_ADVANCING");
    } finally { await ad.end(); await app.end(); }
    try {
      const p = startN0(n0, restored, { ...fresh.env, N0_VERIFIER_URL: ls.env.N0_VERIFIER_URL }); await refusedWith(p, "LEDGER_BINDING_MISMATCH");
      assert.equal(await pii(ro, "VICTIM01"), true, "nothing was served or changed: the older backup still waits for its own ledger");
      // a write privilege on the binding, granted by mistake, stops the service (isolation check)
      await ro.query("GRANT UPDATE ON n0_state TO findfix_app");
      const rdb = database(urlFor(n0.appUrl, restored));
      try { assert.match((await isolationProblems(rdb.pool)).join(";"), /n0_state: unexpected UPDATE/); } finally { await rdb.pool.end(); await ro.query("REVOKE UPDATE ON n0_state FROM findfix_app"); }
    } finally { await ro.end(); }
  } finally { wa.setLedger(null); await db.pool.end(); await o.end(); await dropDb(n0, restored); await dropDb(n0); }
});

test("C2 and P1-2: an erasure is written only to the ledger the database is bound to, exactly at its anchor; a mirror required at provisioning is required everywhere", async (t) => {
  const n0 = await makeN0Db(), ls = ledgerSetup(n0, { mirror: true }); await initLedger(n0, ls);
  const o = await connect(n0.ownerUrl), db = database(n0.appUrl), real = createLedger(ls.opts);
  const token = await createOperator({ N0_OWNER_DATABASE_URL: n0.ownerUrl }, "ops-admin", "ADMIN");
  const cli = (argv, extra = {}) => adminRun(argv, { N0_ADMIN_DATABASE_URL: n0.adminUrl, N0_DATABASE_NAME: n0.name, N0_ADMIN_TOKEN: token, N0_IDENTITY_ID: n0.identity, TRACKING_LINK_KEY: hex(), ...ls.env, ...extra });
  try {
    for (const r of ["CLIERA01", "CLIERA02", "CLIERA03", "CLIERA04"]) await victim(o, r);
    assert.deepEqual(await cli(["erase", "--ref", "CLIERA01", "--reason", "SUBJECT_REQUEST_EMAIL"]), { erased: true, ref_code: "CLIERA01" });
    // the operator host keeps an older copy of ledger + checkpoint + mirror (synced folder, restored backup ...)
    const copy = ledgerSetup(n0, { mirror: true, pairs: ls.pairs });
    for (const [a, b] of [[ls.opts.dir, copy.opts.dir], [ls.opts.checkpointDir, copy.opts.checkpointDir], [ls.opts.mirrorDir, copy.opts.mirrorDir]]) fs.cpSync(a, b, { recursive: true });
    assert.deepEqual(await cli(["erase", "--ref", "CLIERA02", "--reason", "SUBJECT_REQUEST_PHONE"]), { erased: true, ref_code: "CLIERA02" });
    const before = real.verify();

    await t.test("C2: the CLI pointed at the stale copy is refused; nothing is erased; the bound ledger is unchanged", async () => {
      await assert.rejects(() => cli(["erase", "--ref", "CLIERA03", "--reason", "SUBJECT_REQUEST_EMAIL"], copy.env), { code: "LEDGER_TRUNCATED" });
      assert.equal(await pii(o, "CLIERA03"), true, "not erased in the database");
      assert.equal(createLedger(copy.opts).verify().seq, before.seq - 1, "nothing written to the copy either");
      assert.equal(real.verify().seq, before.seq);
      await o.query("UPDATE waitlist_entries SET created_at=now()-interval '40 days' WHERE ref_code='CLIERA04'");
      await assert.rejects(() => cli(["purge", "--days", "30", "--statuses", "NEW"], copy.env), { code: "LEDGER_TRUNCATED" });
      assert.equal(await pii(o, "CLIERA04"), true, "retention purge refused as well");
      const rows = (await o.query("SELECT outcome,detail FROM n0_admin_audit WHERE action='erase' ORDER BY seq")).rows.map((r) => `${r.outcome}:${r.detail.code || r.detail.reason}`);
      assert.deepEqual(rows, ["OK:SUBJECT_REQUEST_EMAIL", "OK:SUBJECT_REQUEST_PHONE", "FAILED:LEDGER_TRUNCATED"]);
    });

    await t.test("the mirror requirement is a property of the binding, not of each environment", async () => {
      const noMirror = { ...ls.env }; delete noMirror.N0_LEDGER_MIRROR_DIR;
      await assert.rejects(() => cli(["erase", "--ref", "CLIERA03", "--reason", "SUBJECT_REQUEST_EMAIL"], { N0_LEDGER_MIRROR_DIR: "" }), { code: "LEDGER_MIRROR_REQUIRED" });
      await assert.rejects(() => reconcile(db, createLedger({ ...ls.opts, mirrorDir: null })), { code: "LEDGER_MIRROR_REQUIRED" });
      assert.equal(await pii(o, "CLIERA03"), true);
    });

    await t.test("a ledger AHEAD of the database (transaction failed after the append) is caught up before the next record; never skipped", async () => {
      wa.setLedger(real);
      try {
        await assert.rejects(() => db.tx(null, async (c) => { await signedContext(c, {}, { kind: "system", scope: "waitlist" }); const e = (await c.query("SELECT id,ref_code FROM waitlist_entries WHERE ref_code='CLIERA03' FOR UPDATE")).rows[0]; await wa.eraseEntry(c, e, "PLATFORM", { kind: "SYSTEM", id: null }); throw new Error("crash before commit"); }), /crash/);
        assert.equal(await pii(o, "CLIERA03"), true); assert.equal(real.verify().seq, before.seq + 1, "the ledger holds the erasure the database rolled back");
        await assert.rejects(() => o.query("SELECT 1").then(() => createLedger(ls.opts).append("erase", "CLIERA04", "SUBJECT", { genesis: before.genesisSig, seq: before.seq, head: before.head })), { code: "LEDGER_AHEAD" });
        await eraseAsSystem(db, "CLIERA04");
        assert.equal(await pii(o, "CLIERA03"), false, "the pending erasure was applied first"); assert.equal(await pii(o, "CLIERA04"), false);
        const st = real.verify(), anchor = (await o.query("SELECT value FROM n0_state WHERE key='ledger_anchor'")).rows[0].value;
        assert.deepEqual([anchor.seq, anchor.head], [st.seq, st.head]);
      } finally { wa.setLedger(null); }
    });

    await t.test("P3-1: reconciliations racing erasures never report a false LEDGER_TRUNCATED", async () => {
      const refs = Array.from({ length: 6 }, (_, i) => `RACE000${i}`); for (const r of refs) await victim(o, r);
      wa.setLedger(real);
      try {
        const out = await Promise.all([...refs.map((r) => eraseAsSystem(db, r).then(() => "erase-ok", (e) => "erase-" + (e.code || e.message))), ...[1, 2, 3, 4].map(() => reconcile(db, createLedger(ls.opts)).then(() => "rec-ok", (e) => "rec-" + (e.code || e.message)))]);
        assert.deepEqual([...new Set(out)].sort(), ["erase-ok", "rec-ok"], JSON.stringify(out));
        assert.equal((await o.query("SELECT count(*)::int n FROM waitlist_entries WHERE ref_code LIKE 'RACE%' AND erased_at IS NULL")).rows[0].n, 0);
        assert.equal((await reconcile(db, real)).records_applied, 0, "idempotent");
      } finally { wa.setLedger(null); }
    });
  } finally { wa.setLedger(null); await db.pool.end(); await o.end(); await dropDb(n0); }
});

test("X1 and P2-1: the administration credential alone reaches nothing; an operator session may only erase WITH a ledger record; the audit identity comes from the database", async (t) => {
  const n0 = await makeN0Db(), ls = ledgerSetup(n0); await initLedger(n0, ls);
  const o = await connect(n0.ownerUrl);
  const tok = { admin: await createOperator({ N0_OWNER_DATABASE_URL: n0.ownerUrl }, "ops-admin", "ADMIN"), viewer: await createOperator({ N0_OWNER_DATABASE_URL: n0.ownerUrl }, "ops-viewer", "VIEWER") };
  await o.query("INSERT INTO privacy_notices(purpose,version,body,created_by,status,activated_at) VALUES('WAITLIST_PROCESSING',1,'synthetic notice v1',gen_random_uuid(),'ACTIVE',now())");
  for (const r of ["ADMINER1", "KEEPER01"]) await victim(o, r);
  const ad = await connect(n0.adminUrl), ad2 = await connect(n0.adminUrl);
  try {
    await t.test("no operator session: no personal data, no change, no audit row, no switch", async () => {
      assert.equal(await sqlErr(ad, "SELECT contact_value FROM waitlist_entries"), "OK:0", "rows are invisible");
      assert.equal(await sqlErr(ad, "UPDATE waitlist_entries SET display_name=NULL,contact_value=NULL,contact_hash=NULL,manage_token_hash=NULL,province=NULL,trade=NULL,source='{}',erased_at=now() WHERE ref_code='ADMINER1'"), "OK:0", "X1: no erasure without a session");
      assert.equal(await sqlErr(ad, "UPDATE privacy_notices SET body='silently changed' WHERE status='ACTIVE'"), "OK:0");
      assert.equal(await sqlErr(ad, "INSERT INTO n0_admin_audit(operator,action,outcome,detail) VALUES('founder','erase','OK','{}')"), "N0_ADMIN_SESSION_REQUIRED", "no forged audit row");
      assert.equal(await sqlErr(ad, "UPDATE platform_settings SET value='true' WHERE key='waitlist_collection_active'"), "42501");
      assert.equal(await sqlErr(ad, "SELECT n0_admin_set_collection(true,'D-0001')"), "N0_ADMIN_SESSION_REQUIRED");
      assert.equal(await sqlErr(ad, "SELECT token_hash FROM n0_operators"), "42501");
      assert.equal(await sqlErr(ad, "SELECT count(*) FROM n0_admin_sessions"), "42501");
      assert.equal(await sqlErr(ad, "SELECT 1 FROM auth_limits"), "42501");
      assert.equal(await pii(o, "ADMINER1"), true);
      assert.equal((await ad.query("SELECT n0_admin_login('n0op_wrong-token-aaaaaaaaaaaaaaaaaaaa','probe') AS s")).rows[0].s, null);
      assert.equal((await o.query("SELECT count(*)::int n FROM n0_admin_audit WHERE operator='unknown' AND action='probe' AND outcome='DENIED' AND db_user='findfix_n0_admin'")).rows[0].n, 1, "a failed login is audited by the database");
    });

    await t.test("a session belongs to its backend: another connection cannot borrow it", async () => {
      assert.ok((await ad.query("SELECT n0_admin_login($1,'probe') AS s", [tok.admin])).rows[0].s);
      assert.equal((await ad.query("SELECT n0_admin_session()->>'name' AS n")).rows[0].n, "ops-admin");
      await ad2.query("SELECT set_config('n0.admin_session',$1,false)", [hex()]);
      assert.equal((await ad2.query("SELECT n0_admin_session() AS s")).rows[0].s, null);
      assert.equal(await sqlErr(ad2, "SELECT contact_value FROM waitlist_entries"), "OK:0");
    });

    await t.test("VIEWER session: notices and settings, never personal data", async () => {
      assert.ok((await ad2.query("SELECT n0_admin_login($1,'probe') AS s", [tok.viewer])).rows[0].s);
      assert.equal(await sqlErr(ad2, "SELECT contact_value FROM waitlist_entries"), "OK:0");
      assert.equal(await sqlErr(ad2, "SELECT body FROM privacy_notices"), "OK:1");
      assert.equal(await sqlErr(ad2, "SELECT n0_admin_set_collection(false,null)"), "N0_ADMIN_SESSION_REQUIRED");
    });

    await t.test("ADMIN session: erasure only with its ledger record; no personal-data edits, no un-erase, no notice rewrite, no forged operator, no consent grant", async () => {
      const erase = "UPDATE waitlist_entries SET display_name=NULL,contact_value=NULL,contact_hash=NULL,manage_token_hash=NULL,province=NULL,trade=NULL,source='{}',erased_at=now() WHERE ref_code=$1";
      assert.equal(await sqlErr(ad, erase, ["ADMINER1"]), "N0_ERASE_NOT_LEDGERED", "X1");
      assert.equal(await pii(o, "ADMINER1"), true);
      assert.equal(await sqlErr(ad, "UPDATE waitlist_entries SET display_name='changed' WHERE ref_code='KEEPER01'"), "N0_ADMIN_ERASE_ONLY");
      assert.equal(await sqlErr(ad, "UPDATE waitlist_entries SET contact_value=NULL,contact_hash=NULL,manage_token_hash=NULL,erased_at=now() WHERE ref_code='KEEPER01'"), "N0_ERASE_INCOMPLETE");
      assert.equal(await sqlErr(ad, "UPDATE privacy_notices SET body='silently changed' WHERE status='ACTIVE'"), "N0_NOTICE_IMMUTABLE");
      assert.equal(await sqlErr(ad, "INSERT INTO waitlist_consents(entry_id,purpose,status,via) SELECT id,'WAITLIST_MARKETING','GRANTED','ADMIN' FROM waitlist_entries WHERE ref_code='KEEPER01'"), "42501", "an operator cannot create consent");
      assert.equal(await sqlErr(ad, "INSERT INTO n0_admin_audit(operator,action,outcome,detail) VALUES('founder','erase','OK','{}')"), "OK:1");
      const forged = (await o.query("SELECT operator,db_user FROM n0_admin_audit ORDER BY seq DESC LIMIT 1")).rows[0];
      assert.deepEqual(forged, { operator: "ops-admin", db_user: "findfix_n0_admin" }, "the database stamps the real operator");
      assert.equal(await sqlErr(ad, "SELECT n0_admin_set_collection(true,null)"), "N0_APPROVAL_REFERENCE_REQUIRED");
      assert.equal(await sqlErr(ad, "SELECT n0_admin_set_collection(true,'D-2026-12-02')"), "OK:1");
      assert.deepEqual((await o.query("SELECT detail FROM n0_admin_audit WHERE action='collection_open'")).rows[0].detail, { approval: "D-2026-12-02" });
      await ad.query("SELECT n0_admin_set_collection(false,null)");
      // the guarded path: the CLI erases with a ledger record; the erased row is final, for every role
      assert.deepEqual(await adminRun(["erase", "--ref", "ADMINER1", "--reason", "SUBJECT_REQUEST_EMAIL", "--case", "T-1001"], { N0_ADMIN_DATABASE_URL: n0.adminUrl, N0_DATABASE_NAME: n0.name, N0_ADMIN_TOKEN: tok.admin, N0_IDENTITY_ID: n0.identity, ...ls.env }), { erased: true, ref_code: "ADMINER1" });
      assert.deepEqual(createLedger(ls.opts).verify().records.map((r) => [r.op, r.ref]), [["erase", "ADMINER1"]]);
      assert.equal(await sqlErr(ad, "UPDATE waitlist_entries SET erased_at=NULL,display_name='back',contact_value='back@example.test',contact_hash=repeat('b',64) WHERE ref_code='ADMINER1'"), "N0_ERASED_IMMUTABLE");
      assert.equal(await sqlErr(o, "UPDATE waitlist_entries SET erased_at=NULL,display_name='back',contact_value='back@example.test',contact_hash=repeat('b',64) WHERE ref_code='ADMINER1'"), "N0_ERASED_IMMUTABLE", "not even the owner");
      assert.equal(await sqlErr(o, "DELETE FROM waitlist_entries WHERE ref_code='KEEPER01'"), "N0_ENTRY_DELETE_FORBIDDEN");
      const w = (await o.query("SELECT detail FROM n0_admin_audit WHERE action='db_write' AND detail->>'table'='waitlist_entries'")).rows.map((r) => r.detail);
      assert.deepEqual(w, [{ table: "waitlist_entries", op: "UPDATE", ref: "ADMINER1" }], "the database audits the row the role changed");
      assert.equal(JSON.stringify((await o.query("SELECT detail FROM n0_admin_audit")).rows).match(/@|example/), null, "no personal data in the audit");
    });

    await t.test("free-text reasons are refused (P3-6); the runtime role cannot write an operator's name into the audit", async () => {
      await assert.rejects(() => adminRun(["erase", "--ref", "KEEPER01", "--reason", "asked by jane.doe@example.test"], { N0_ADMIN_DATABASE_URL: n0.adminUrl, N0_DATABASE_NAME: n0.name, N0_ADMIN_TOKEN: tok.admin, N0_IDENTITY_ID: n0.identity, ...ls.env }), { code: "REASON_REQUIRED" });
      const app = await connect(n0.appUrl);
      try { assert.equal(await sqlErr(app, "INSERT INTO n0_admin_audit(operator,action,outcome,detail) VALUES('founder','erase','OK','{}')"), "N0_AUDIT_OPERATOR_INVALID"); } finally { await app.end(); }
    });
  } finally { await ad.end(); await ad2.end(); await o.end(); await dropDb(n0); }
});

test("X2 and P2-4: a lost genesis cannot be rebuilt even with the signing key; read-only hosts hold no private key; a pre-rotation copy or a retired key is refused", async (t) => {
  const n0 = await makeN0Db(), ls = ledgerSetup(n0, { pairs: { LEDGER01: require("../../server/n0-ledger").generateKeyPair() } }); await initLedger(n0, ls);
  const o = await connect(n0.ownerUrl), db = database(n0.appUrl), restored = n0.name + "_x2";
  wa.setLedger(createLedger(ls.opts));
  try {
    await t.test("X2: rebuilding the genesis from everything the database and the keys reveal fails; the service stays closed", async () => {
      await victim(o, "LOSTGEN1"); const pre = path.join(ls.base, "pre.dump"); dump(n0, n0.name, pre);
      await eraseAsSystem(db, "LOSTGEN1");
      const genesis = JSON.parse(fs.readFileSync(path.join(ls.opts.dir, "erasures.ledger"), "utf8").split("\n")[0]);
      const bound = (await o.query("SELECT value FROM n0_state WHERE key='ledger_genesis'")).rows[0].value;
      assert.deepEqual(Object.keys(bound).sort(), ["genesis", "identity", "mirror"], "no creation time or nonce in the database");
      fs.rmSync(ls.opts.dir, { recursive: true }); fs.rmSync(ls.opts.checkpointDir, { recursive: true });
      await restore(n0, pre, restored);
      // the attacker knows identity, key id, signing key and even the exact original time; only the nonce is missing
      const seed = ls.pairs.LEDGER01.seed, priv = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(seed, "hex")]), format: "der", type: "pkcs8" });
      let matched = 0;
      for (let i = 0; i < 2000; i++) {
        const n = i === 0 ? "0".repeat(64) : crypto.randomBytes(32).toString("hex");
        const sig = crypto.sign(null, Buffer.from(`3|1|${genesis.t}|genesis|GENESIS0|PROVISION|LEDGER01|${n0.identity}|${n}|${"0".repeat(128)}`), priv).toString("hex");
        if (sig === bound.genesis) matched++;
      }
      assert.equal(matched, 0);
      const forged = ledgerSetup(n0, { pairs: ls.pairs }); createLedger(forged.opts).init(n0.identity);
      fs.cpSync(forged.opts.dir, ls.opts.dir, { recursive: true }); fs.cpSync(forged.opts.checkpointDir, ls.opts.checkpointDir, { recursive: true });
      const p = startN0(n0, restored, ls.env); await refusedWith(p, "LEDGER_BINDING_MISMATCH");
      const ro = await connect(urlFor(n0.ownerUrl, restored)); try { assert.equal(await pii(ro, "LOSTGEN1"), true, "not served"); } finally { await ro.end(); }
    });

    await t.test("read-only consumers verify with public keys only and cannot sign", async () => {
      const env = { ...ls.env }; const view = ledgerFromEnv({ ...env, N0_LEDGER_SIGNING_KEYS: "" }, { sign: false });
      assert.deepEqual(view.signingKeys, []);
      assert.throws(() => ledgerFromEnv({ ...env, N0_LEDGER_SIGNING_KEYS: "" }), /N0_LEDGER_SIGNING_KEYS is required/);
      assert.throws(() => ledgerFromEnv({ ...env, N0_LEDGER_KEYS: "LEDGER01=" + hex() }), /no longer accepted/, "HMAC v2 keys are refused");
      const other = require("../../server/n0-ledger").generateKeyPair();
      assert.throws(() => createLedger({ ...ls.opts, signingKeys: [["LEDGER01", other.seed]] }), { code: "LEDGER_KEYS_INVALID" }, "a signing key must match its published public key");
    });

    await t.test("rotation: history verifies with the retired public key; a copy truncated to before the rotation is refused even with a checkpoint signed by the retired key", async () => {
      const fresh = ledgerSetup(n0, { pairs: ls.pairs }); const L1 = createLedger(fresh.opts); L1.init(n0.identity); appendAtHead(L1, "erase", "ROTATE01");
      const pre = { l: fs.readFileSync(L1.file, "utf8"), c: fs.readFileSync(L1.checkpoint, "utf8") };
      const pairs2 = { ...ls.pairs, LEDGER02: require("../../server/n0-ledger").generateKeyPair() };
      const L2 = createLedger({ ...fresh.opts, verifyKeys: Object.entries(pairs2).map(([k, p]) => [k, p.pub]), signingKeys: Object.entries(pairs2).map(([k, p]) => [k, p.seed]) });
      const st = L1.verify(); L2.rotate({ genesis: st.genesisSig, seq: st.seq, head: st.head }); appendAtHead(L2, "erase", "ROTATE02");
      const view = createLedger({ ...fresh.opts, verifyKeys: Object.entries(pairs2).map(([k, p]) => [k, p.pub]), signingKeys: [] });
      assert.equal(view.verify().kid, "LEDGER02"); assert.equal(view.verify().records.length, 2);
      assert.throws(() => appendAtHead(view, "erase", "ROTATE03"), { code: "LEDGER_SIGNING_KEY_UNAVAILABLE" });
      fs.writeFileSync(L1.file, pre.l); fs.writeFileSync(L1.checkpoint, pre.c); // the retired-key holder's consistent pre-rotation copy
      assert.throws(() => view.verify(), { code: "LEDGER_KEY_NOT_ACTIVE" });
      assert.throws(() => createLedger({ ...fresh.opts, verifyKeys: [["LEDGER02", pairs2.LEDGER02.pub]], signingKeys: [] }).verify(), { code: "LEDGER_KEY_UNAVAILABLE" }, "the retired public key is needed for history");
    });
  } finally { wa.setLedger(null); await db.pool.end(); await o.end(); await dropDb(n0, restored); await dropDb(n0); }
});

test("H3 / H4 / ACL1: foreign explicit ACEs on a restored ledger are removed at start-up and detected by SID, whatever the account name", { skip: process.platform !== "win32" }, async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "n0-acl-"));
  try {
    const l = { dir: path.join(base, "ledger"), checkpointDir: path.join(base, "checkpoint"), mirrorDir: path.join(base, "mirror") };
    for (const [d, f] of [[l.dir, "erasures.ledger"], [l.checkpointDir, "ledger.checkpoint"], [l.mirrorDir, "erasures.ledger"]]) { fs.mkdirSync(d); fs.writeFileSync(path.join(d, f), "x\n"); }
    const icacls = (...a) => execFileSync(path.join(process.env.SystemRoot, "System32", "icacls.exe"), a, { stdio: "pipe", windowsHide: true });
    secureDir(l.dir); // owner-only, then a restore/installer adds explicit foreign entries
    icacls(l.dir, "/grant", "*S-1-5-19:(OI)(CI)R"); icacls(path.join(l.dir, "erasures.ledger"), "/grant", "*S-1-5-20:R"); icacls(path.join(l.checkpointDir, "ledger.checkpoint"), "/grant", "*S-1-1-0:R");
    const before = [...aclProblems(l.dir), ...aclProblems(path.join(l.dir, "erasures.ledger")), ...aclProblems(path.join(l.checkpointDir, "ledger.checkpoint"))].join(";");
    for (const [sid, abbr] of [["S-1-5-19", "LS"], ["S-1-5-20", "NS"], ["S-1-1-0", "WD"]]) assert.match(before, new RegExp(`access for (${sid}|${abbr})(;|$)`), `H4: ${sid} detected`);
    assert.match(aclProblems(l.mirrorDir).join(";"), /not protected/, "a directory inheriting from its parent is reported");
    assert.deepEqual(ledgerAclProblems(l, { enforce: true }), [], "ACL1: start-up enforcement rebuilds every DACL");
    const tmp = path.join(base, "acl.txt"); icacls(path.join(l.dir, "erasures.ledger"), "/save", tmp);
    const sddl = fs.readFileSync(tmp, "utf16le"); fs.rmSync(tmp);
    assert.doesNotMatch(sddl, /S-1-5-19|S-1-5-20|S-1-1-0|;(LS|NS|WD|BA|BU|AU)\)/, "H3: no foreign entry survives");
    assert.equal((sddl.match(/\(A;/g) || []).length, 2, "exactly two entries: the current user and SYSTEM");
    assert.match(sddl, new RegExp(`;SY\\)`)); assert.match(sddl, new RegExp(`;${userSid()}\\)`));
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});
