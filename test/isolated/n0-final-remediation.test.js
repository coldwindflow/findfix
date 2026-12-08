"use strict";
// FINDFIX-N0-FINAL-REMEDIATION (synthetic data, disposable databases on the dedicated N0 cluster).
//   REQUIRED REGRESSION: delete a registration -> lose the ledger -> restore an older database backup -> start-up MUST fail closed.
//   Plus: stale ledger replacement, wrong identity, interrupted writes, repeated/concurrent reconciliation, key rotation, restricted administration role,
//   Turnstile before OTP (synthetic local verification endpoint only) and the authenticated trusted-ingress contract (forged client-address headers).
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn, execFileSync } = require("node:child_process");
const { Client } = require("pg");
const { createOperator, ledgerInit } = require("../../scripts/n0-provision");
const { run: adminRun } = require("../../scripts/n0-admin");
const { database } = require("../../server/db");
const { createN0App } = require("../../server/n0");
const { createLedger, generateKeyPair } = require("../../server/n0-ledger");
const { reconcile, ledgeredAppend } = require("../../server/n0-reconcile");
const { signedContext } = require("../../server/security-context");
const { edgeSignature } = require("../../server/edge-auth");
const { aclProblems } = require("../../server/fs-secure");
const { idHash } = require("../../server/cdp");
const wa = require("../../server/waitlist-admin");
const { otp } = require("../../server/integrations");
const { fixtureVerifier, hex, urlFor, makeN0Db, dropDb, ledgerSetup, initLedger, appendAtHead, keyPairs, keyOpts } = require("./n0-support");

const BIN = process.env.PG_BIN || "C:/Program Files/PostgreSQL/18/bin";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = (port, method, p, body, headers = {}) => new Promise((resolve) => {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const r = http.request({ host: "127.0.0.1", port, method, path: p, headers: { ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}), ...headers } }, (res) => { let d = ""; res.on("data", (c) => (d += c)); res.on("end", () => { let j = null; try { j = JSON.parse(d); } catch {} resolve({ status: res.statusCode, data: j, headers: res.headers }); }); });
  r.on("error", (e) => resolve({ status: "ERR " + e.code })); if (payload) r.write(payload); r.end();
});
const owner = async (url) => { const c = new Client({ connectionString: url }); await c.connect(); return c; };
const pgTools = (n0) => { const u = new URL(n0.ownerUrl); return { env: { ...process.env, PGPASSWORD: decodeURIComponent(u.password) }, args: ["-h", "127.0.0.1", "-p", u.port, "-U", decodeURIComponent(u.username)] }; };
const victim = async (o, ref, contact = `victim-${ref.toLowerCase()}@example.test`) => {
  await o.query("INSERT INTO waitlist_entries(kind,display_name,contact_kind,contact_value,contact_hash,ref_code,manage_token_hash) VALUES('CONSUMER','ผู้ทดสอบสังเคราะห์','EMAIL',$1,$2,$3,$4)", [contact, idHash("WAITLIST:EMAIL", contact), ref, hex()]);
  return contact;
};
const eraseAsSystem = (db, ref) => db.tx(null, async (c) => { await signedContext(c, {}, { kind: "system", scope: "waitlist" }); const e = (await c.query("SELECT id,ref_code FROM waitlist_entries WHERE ref_code=$1", [ref])).rows[0]; await wa.eraseEntry(c, e, "PLATFORM", { kind: "SYSTEM", id: null }); });
const pii = async (o, ref) => (await o.query("SELECT contact_value IS NOT NULL AS p FROM waitlist_entries WHERE ref_code=$1", [ref])).rows[0]?.p;
function startN0(env) {
  const p = spawn(process.execPath, [path.resolve("server/n0-main.js")], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, USERDOMAIN: process.env.USERDOMAIN, USERNAME: process.env.USERNAME, ...env }, stdio: "pipe" });
  p.out = ""; p.stdout.on("data", (d) => (p.out += d)); p.stderr.on("data", (d) => (p.out += d)); p.done = new Promise((r) => p.on("exit", (c) => r(c))); return p;
}
const exitsWith = async (p, code, why) => { assert.equal(await Promise.race([p.done, sleep(12000).then(() => "STILL RUNNING")]), 1, why); assert.equal(p.out.includes(code), true, `${why}: ${p.out}`); };

test("REGRESSION: delete registration -> lose ledger -> restore older database backup -> start-up fails closed; only restoring the ledger itself recovers", async () => {
  const n0 = await makeN0Db(), ls = ledgerSetup(n0); await initLedger(n0, ls);
  const o = await owner(n0.ownerUrl), db = database(n0.appUrl), ledger = createLedger(ls.opts), restored = n0.name + "_r";
  const lp = 3500 + Math.floor(Math.random() * 90);
  const env = (extra = {}) => ({ NODE_ENV: "development", N0_PUBLIC_ORIGIN: `http://127.0.0.1:${lp}`, N0_LISTEN_PORT: String(lp), DATABASE_URL: urlFor(n0.appUrl, restored), N0_DATABASE_NAME: restored, CONTEXT_SIGNING_KEY: process.env.CONTEXT_SIGNING_KEY, TRACKING_LINK_KEY: hex(), N0_MAINTENANCE_MS: "100000", ...ls.env, ...extra });
  wa.setLedger(ledger);
  try {
    await victim(o, "VICTIM01");
    const { env: penv, args } = pgTools(n0), dump = path.join(ls.base, "older.dump");
    execFileSync(path.join(BIN, "pg_dump"), [...args, "-Fc", "-d", n0.name, "-f", dump], { env: penv }); // the OLDER backup still holds the person
    await eraseAsSystem(db, "VICTIM01");                                                                   // the person is deleted (ledger + anchor written)
    assert.equal(await pii(o, "VICTIM01"), false);
    const ledgerBackup = fs.readFileSync(ledger.file, "utf8");                                           // the separately kept ledger backup (D14)
    fs.rmSync(ledger.file);                                                                               // the ledger is LOST
    const a = await owner(urlFor(n0.ownerUrl, "postgres")); await a.query(`CREATE DATABASE ${restored}`); await a.end();
    execFileSync(path.join(BIN, "pg_restore"), [...args, "--exit-on-error", "-d", restored, dump], { env: penv }); // the older backup is restored
    ls.env.N0_VERIFIER_URL = await fixtureVerifier(n0, ls, restored);
    const ro = await owner(urlFor(n0.ownerUrl, restored));
    try {
      assert.equal(await pii(ro, "VICTIM01"), true, "the restored backup holds the deleted person (the risk)");
      let p = startN0(env());
      await exitsWith(p, "LEDGER_MISSING", "start-up with the lost ledger fails closed");
      assert.equal(String((await raw(lp, "GET", "/healthz")).status).startsWith("ERR"), true, "and never listens");
      const rdb = database(urlFor(n0.appUrl, restored));
      try { await assert.rejects(() => reconcile(rdb, createLedger(ls.opts)), { code: "LEDGER_MISSING" }); } finally { await rdb.pool.end(); }
      assert.equal(await pii(ro, "VICTIM01"), true, "nothing was served or changed");
      // the operator cannot paper over the loss: provisioning refuses a new ledger (checkpoint still exists, and the database is bound to the lost one) ...
      await assert.rejects(() => ledgerInit({ ...ls.env, N0_OWNER_DATABASE_URL: urlFor(n0.ownerUrl, restored) }, true), (e) => ["LEDGER_BINDING_MISMATCH", "LEDGER_ALREADY_INITIALIZED"].includes(e.code));
      // ... and a ledger re-created in fresh locations (checkpoint lost too) is refused by the database binding
      const fresh = ledgerSetup(n0, { pairs: ls.pairs }); createLedger(fresh.opts).init(n0.identity);
      p = startN0(env(fresh.env)); await exitsWith(p, "LEDGER_BINDING_MISMATCH", "a re-initialised ledger is not accepted");
      // recovery = restore the LEDGER from its own backup: start-up reconciles and the deleted person stays deleted
      fs.writeFileSync(ledger.file, ledgerBackup);
      p = startN0(env()); let up = false; for (let i = 0; i < 48 && !up; i++) { await sleep(250); up = (await raw(lp, "GET", "/healthz")).status === 200; }
      try { assert.equal(up, true, p.out); assert.equal(await pii(ro, "VICTIM01"), false, "reconciled: the deletion is re-applied before service"); } finally { p.kill(); await p.done; }
    } finally { await ro.end(); }
  } finally { wa.setLedger(null); await db.pool.end(); await o.end(); await dropDb(n0, restored); await dropDb(n0); fs.rmSync(ls.base, { recursive: true, force: true }); }
});

test("ledger integrity: stale replacement, wrong identity, interrupted writes, repeated and concurrent reconciliation, key rotation", async (t) => {
  const n0 = await makeN0Db(), ls = ledgerSetup(n0, { mirror: true, pairs: keyPairs(["LEDGER01", "LEDGER02"]) });
  const init = await initLedger(n0, ls); assert.equal(init.kid, "LEDGER02", "genesis is signed with the active key (the last verification key)");
  const o = await owner(n0.ownerUrl), db = database(n0.appUrl), ledger = createLedger(ls.opts);
  wa.setLedger(ledger);
  const snap = () => ({ l: fs.readFileSync(ledger.file, "utf8"), c: fs.readFileSync(ledger.checkpoint, "utf8"), m: fs.readFileSync(path.join(ls.opts.mirrorDir, "erasures.ledger"), "utf8") });
  const put = (s) => { fs.writeFileSync(ledger.file, s.l); fs.writeFileSync(ledger.checkpoint, s.c); fs.writeFileSync(path.join(ls.opts.mirrorDir, "erasures.ledger"), s.m); };
  try {
    for (const r of ["STALE001", "STALE002", "STALE003", "STALE004", "STALE005"]) await victim(o, r);
    await eraseAsSystem(db, "STALE001");
    const older = snap();
    await eraseAsSystem(db, "STALE002");
    const current = snap();

    await t.test("stale ledger replacement is refused (alone, with its checkpoint, and against the mirror)", async () => {
      fs.writeFileSync(ledger.file, older.l); assert.throws(() => ledger.verify(), { code: "LEDGER_STALE" }, "older ledger, current checkpoint"); put(current);
      fs.writeFileSync(ledger.file, older.l); fs.writeFileSync(ledger.checkpoint, older.c); assert.throws(() => ledger.verify(), { code: "LEDGER_MIRROR_MISMATCH" }, "older ledger + older checkpoint, current mirror"); put(current);
      put(older); // all three replaced consistently by an older copy: the database anchor still knows more
      await assert.rejects(() => reconcile(db, createLedger(ls.opts)), { code: "LEDGER_TRUNCATED" }); put(current);
      const mf = path.join(ls.opts.mirrorDir, "erasures.ledger"); fs.renameSync(mf, mf + ".away"); assert.throws(() => ledger.verify(), { code: "LEDGER_MIRROR_MISSING" }); fs.renameSync(mf + ".away", mf);
      assert.equal(ledger.verify().seq, 3);
    });

    await t.test("wrong identity: a ledger of another N0 identity, or an invalid initialisation, is refused", async () => {
      const foreign = ledgerSetup({ identity: crypto.randomUUID() }, { pairs: ls.pairs }); createLedger(foreign.opts).init(foreign.opts.identity);
      assert.throws(() => createLedger({ ...foreign.opts, identity: n0.identity }).verify(), { code: "LEDGER_IDENTITY_MISMATCH" });
      assert.throws(() => createLedger(ls.opts).init("not-a-uuid"), { code: "LEDGER_INIT_INVALID" });
      assert.throws(() => createLedger(ls.opts).init(n0.identity), { code: "LEDGER_ALREADY_INITIALIZED" });
      await assert.rejects(() => ledgerInit({ ...ls.env, N0_IDENTITY_ID: crypto.randomUUID(), N0_OWNER_DATABASE_URL: n0.ownerUrl }, true), { code: "IDENTITY_MISMATCH" });
      await assert.rejects(() => ledgerInit({ ...ls.env, N0_OWNER_DATABASE_URL: n0.ownerUrl }, false), { code: "CONFIRMATION_REQUIRED" });
      assert.throws(() => createLedger({ ...ls.opts, checkpointDir: ls.opts.dir }), { code: "LEDGER_LOCATIONS_NOT_INDEPENDENT" });
    });

    await t.test("interrupted writes: torn line, crash between ledger and checkpoint, leftover temp file, lost/forged checkpoint, database rollback after the ledger write", async () => {
      fs.writeFileSync(ledger.file, current.l.slice(0, -7)); fs.writeFileSync(path.join(ls.opts.mirrorDir, "erasures.ledger"), current.l.slice(0, -7));
      assert.throws(() => ledger.verify(), { code: "LEDGER_TORN_WRITE" }); assert.throws(() => ledger.append("erase", "STALE003", "SUBJECT"), { code: "LEDGER_TORN_WRITE" }); put(current);
      // crash after the ledger+mirror append but before the checkpoint rename: the ledger is AHEAD of its checkpoint, which is accepted; the next append re-checkpoints
      const ck = fs.readFileSync(ledger.checkpoint, "utf8"); appendAtHead(ledger, "mk_grant", "STALE003"); fs.writeFileSync(ledger.checkpoint, ck);
      fs.writeFileSync(ledger.checkpoint + ".tmp", "{half"); // leftover of an interrupted atomic write
      assert.equal(ledger.verify().seq, 4); appendAtHead(ledger, "mk_withdraw", "STALE003"); assert.equal(JSON.parse(fs.readFileSync(ledger.checkpoint, "utf8")).seq, 5);
      const ck5 = fs.readFileSync(ledger.checkpoint, "utf8");
      fs.renameSync(ledger.checkpoint, ledger.checkpoint + ".away"); assert.throws(() => ledger.verify(), { code: "CHECKPOINT_MISSING" }); fs.renameSync(ledger.checkpoint + ".away", ledger.checkpoint);
      fs.writeFileSync(ledger.checkpoint, ck5.replace(/"seq":5/, '"seq":2')); assert.throws(() => ledger.verify(), { code: "CHECKPOINT_TAMPERED" }); fs.writeFileSync(ledger.checkpoint, ck5);
      // the database transaction fails AFTER the ledger write: the ledger is ahead of the database, never behind, and reconciliation completes the erasure
      await assert.rejects(() => db.tx(null, async (c) => { await signedContext(c, {}, { kind: "system", scope: "waitlist" }); const e = (await c.query("SELECT id,ref_code FROM waitlist_entries WHERE ref_code='STALE003'")).rows[0]; await wa.eraseEntry(c, e, "PLATFORM", { kind: "SYSTEM", id: null }); throw new Error("crash before commit"); }), /crash/);
      assert.equal(await pii(o, "STALE003"), true, "rolled back in the database");
      const r = await reconcile(db, ledger); assert.equal(r.erased_reapplied, 1); assert.equal(await pii(o, "STALE003"), false);
      assert.equal(r.records_applied, 3, "the two records appended outside a transaction and the rolled-back erasure");
    });

    await t.test("repeated and concurrent reconciliation is idempotent and serialised", async () => {
      await assert.rejects(() => o.query("UPDATE waitlist_entries SET erased_at=NULL,display_name='x1',contact_value='again@example.test',contact_hash=repeat('e',64),contact_kind='EMAIL' WHERE ref_code='STALE001'"), /N0_ERASED_IMMUTABLE/, "an erased entry is final");
      await assert.rejects(() => db.tx(null, async (c) => { await signedContext(c, {}, { kind: "system", scope: "waitlist" }); const e = (await c.query("SELECT id,ref_code FROM waitlist_entries WHERE ref_code='STALE004'")).rows[0]; await wa.eraseEntry(c, e, "PLATFORM", { kind: "SYSTEM", id: null }); throw new Error("crash before commit"); }), /crash/);
      const rs = await Promise.all([1, 2, 3, 4].map(() => reconcile(db, createLedger(ls.opts))));
      assert.equal(rs.reduce((s, x) => s + x.erased_reapplied, 0), 1, "erased exactly once"); assert.equal(await pii(o, "STALE004"), false);
      const again = await reconcile(db, ledger); assert.deepEqual([again.erased_reapplied, again.marketing_withdrawn_reapplied], [0, 0]);
    });

    await t.test("key rotation keeps history verifiable; the old key must be retained; forged rotation is detected", async () => {
      const pairs3 = { ...ls.pairs, LEDGER03: generateKeyPair() };
      const L3 = createLedger({ ...ls.opts, ...keyOpts(pairs3) });
      const cur = ledger.verify(); assert.throws(() => ledger.rotate({ genesis: cur.genesisSig, seq: cur.seq, head: cur.head }), { code: "LEDGER_KEY_ALREADY_ACTIVE" });
      assert.throws(() => createLedger({ ...ls.opts, ...keyOpts(pairs3, ["LEDGER02"]) }).rotate({ genesis: cur.genesisSig, seq: cur.seq, head: cur.head }), { code: "LEDGER_SIGNING_KEY_UNAVAILABLE" }, "the new private key is needed");
      const r = await db.tx(null, async (c) => { await signedContext(c, {}, { kind: "system", scope: "waitlist" }); return ledgeredAppend(c, L3, null, null, null, { rotate: true }); }); assert.equal(r.kid, "LEDGER03");
      assert.throws(() => ledger.verify(), { code: "LEDGER_KEY_NOT_ACTIVE" }, "a process still configured for the old active key stops (restart with the new keys)");
      wa.setLedger(L3); await eraseAsSystem(db, "STALE005");
      const st = L3.verify(); assert.equal(st.kid, "LEDGER03"); assert.equal(st.all.filter((x) => x.op === "rotate").length, 1);
      assert.equal(JSON.parse(fs.readFileSync(L3.checkpoint, "utf8")).kid, "LEDGER03", "checkpoint signed with the new key");
      assert.throws(() => createLedger({ ...ls.opts, verifyKeys: [["LEDGER03", pairs3.LEDGER03.pub]], signingKeys: [] }).verify(), { code: "LEDGER_KEY_UNAVAILABLE" }, "history needs the retired public key");
      const text = fs.readFileSync(L3.file, "utf8"); fs.writeFileSync(L3.file, text.replace('"ref":"LEDGER03"', '"ref":"LEDGER01"')); fs.writeFileSync(path.join(ls.opts.mirrorDir, "erasures.ledger"), text.replace('"ref":"LEDGER03"', '"ref":"LEDGER01"'));
      assert.throws(() => L3.verify(), { code: "LEDGER_TAMPERED" }); fs.writeFileSync(L3.file, text); fs.writeFileSync(path.join(ls.opts.mirrorDir, "erasures.ledger"), text);
      const rr = await reconcile(db, L3); assert.equal(rr.ledger_seq, st.seq, "reconciliation works across the rotation");
    });

    await t.test("files are owner-only (ledger, checkpoint, mirror)", async () => {
      for (const target of [ls.opts.dir, ledger.file, ls.opts.checkpointDir, ledger.checkpoint, ls.opts.mirrorDir, path.join(ls.opts.mirrorDir, "erasures.ledger")]) assert.deepEqual(aclProblems(target), [], target);
    });
  } finally { wa.setLedger(null); await db.pool.end(); await o.end(); await dropDb(n0); fs.rmSync(ls.base, { recursive: true, force: true }); }
});

test("restricted administration role: no superuser, no other role, no extra privilege; authorized erase with reason; protected audit; owner-only exports", async () => {
  const n0 = await makeN0Db(), ls = ledgerSetup(n0); await initLedger(n0, ls);
  const o = await owner(n0.ownerUrl), ledger = createLedger(ls.opts);
  const op = { admin: await createOperator({ N0_OWNER_DATABASE_URL: n0.ownerUrl }, "ops-admin", "ADMIN"), viewer: await createOperator({ N0_OWNER_DATABASE_URL: n0.ownerUrl }, "ops-viewer", "VIEWER") };
  const trackingKey = process.env.TRACKING_LINK_KEY;
  const env = (token, extra = {}) => ({ N0_ADMIN_DATABASE_URL: n0.adminUrl, N0_DATABASE_NAME: n0.name, N0_ADMIN_TOKEN: token, TRACKING_LINK_KEY: trackingKey, ...ls.env, ...extra });
  const cli = (token, ...argv) => adminRun(argv, env(token));
  try {
    await assert.rejects(() => adminRun(["stats"], env(op.admin, { N0_ADMIN_DATABASE_URL: n0.ownerUrl })), { code: "ELEVATED_ROLE" }, "the owner/superuser credential is refused");
    await assert.rejects(() => adminRun(["stats"], env(op.admin, { N0_ADMIN_DATABASE_URL: n0.appUrl })), { code: "WRONG_ROLE" }, "the runtime role is refused");
    await assert.rejects(() => adminRun(["stats"], env(op.admin, { N0_ADMIN_DATABASE_URL: undefined })), { code: "WRONG_DATABASE" });
    await o.query("GRANT SELECT ON public.tenants TO findfix_n0_admin");
    try { await assert.rejects(() => cli(op.admin, "stats"), { code: "ADMIN_ROLE_OVER_PRIVILEGED" }); } finally { await o.query("REVOKE ALL ON public.tenants FROM findfix_n0_admin"); }
    await o.query("GRANT DELETE ON public.n0_admin_audit TO findfix_n0_admin");
    try { await assert.rejects(() => cli(op.admin, "stats"), { code: "ADMIN_ROLE_OVER_PRIVILEGED" }); } finally { await o.query("REVOKE DELETE ON public.n0_admin_audit FROM findfix_n0_admin"); }
    assert.equal((await cli(op.admin, "stats")).totals.entries, 0); await assert.rejects(() => cli(op.viewer, "stats"), { code: "DENIED" }, "personal-data statistics are ADMIN-only");
    // what the administration role itself can and cannot do in SQL
    const ad = await owner(n0.adminUrl);
    try {
      const tryq = async (sql) => { try { const r = await ad.query(sql); return `OK:${r.rowCount}`; } catch (e) { return e.code; } };
      for (const sql of ["SELECT 1 FROM tenants", "UPDATE n0_admin_audit SET outcome='OK'", "DELETE FROM n0_admin_audit", "TRUNCATE n0_admin_audit", "ALTER TABLE n0_admin_audit DISABLE TRIGGER n0_admin_audit_guard", "INSERT INTO n0_operators(name,role,token_hash) VALUES('x1','ADMIN',repeat('a',64))", "UPDATE n0_identity SET db_name='x'", "DELETE FROM waitlist_entries", "UPDATE waitlist_consents SET status='GRANTED'", "CREATE TABLE public.x(a int)", "SELECT 1 FROM authz.context_key"])
        assert.notEqual((await tryq(sql)).startsWith("OK"), true, sql);
      assert.equal(await tryq("UPDATE platform_settings SET value='true' WHERE key='network_active'"), "42501", "no direct write on any platform switch");
      assert.equal(await tryq("UPDATE platform_settings SET value='true' WHERE key='waitlist_collection_active'"), "42501", "the collection switch only through the audited function");
      assert.equal((await o.query("SELECT value FROM platform_settings WHERE key='network_active'")).rows[0].value, false);
    } finally { await ad.end(); }
    // authorized erasure: reason required, by reference or by contact, recorded in the ledger (reference only) and in the audit (operator + reason, no personal data)
    const contact = await victim(o, "ERASE001"); await victim(o, "ERASE002", "second@example.test");
    await assert.rejects(() => cli(op.viewer, "erase", "--ref", "ERASE001", "--reason", "SUBJECT_REQUEST_EMAIL"), { code: "DENIED" });
    await assert.rejects(() => cli(op.admin, "erase", "--ref", "ERASE001"), { code: "REASON_REQUIRED" });
    await assert.rejects(() => cli(op.admin, "erase", "--ref", "ERASE001", "--contact", contact, "--reason", "SUBJECT_REQUEST_EMAIL"), { code: "USAGE" });
    await assert.rejects(() => cli(op.admin, "erase", "--ref", "NOPE0000", "--reason", "SUBJECT_REQUEST_EMAIL"), { code: "NOT_FOUND" });
    assert.deepEqual(await cli(op.admin, "erase", "--ref", "ERASE001", "--reason", "SUBJECT_REQUEST_EMAIL", "--case", "T-0001"), { erased: true, ref_code: "ERASE001" });
    assert.deepEqual(await cli(op.admin, "erase", "--contact", "Second@Example.test", "--reason", "SUBJECT_REQUEST_PHONE"), { erased: true, ref_code: "ERASE002" });
    assert.equal(await pii(o, "ERASE001"), false); assert.equal(await pii(o, "ERASE002"), false);
    assert.deepEqual(ledger.verify().records.map((r) => [r.op, r.ref, r.how]), [["erase", "ERASE001", "PLATFORM"], ["erase", "ERASE002", "PLATFORM"]]);
    const ev = (await o.query("SELECT e.detail FROM waitlist_events e JOIN waitlist_entries w ON w.id=e.entry_id WHERE w.ref_code='ERASE001' AND e.action='erased'")).rows[0].detail;
    assert.deepEqual([ev.operator, ev.reason, ev.case], ["ops-admin", "SUBJECT_REQUEST_EMAIL", "T-0001"]);
    const auditRows = (await o.query("SELECT operator,action,outcome,detail FROM n0_admin_audit WHERE action='erase' ORDER BY seq")).rows;
    assert.deepEqual(auditRows.map((r) => `${r.operator}:${r.outcome}`), ["ops-viewer:DENIED", "ops-admin:FAILED", "ops-admin:FAILED", "ops-admin:FAILED", "ops-admin:OK", "ops-admin:OK"]);
    assert.equal(JSON.stringify(auditRows).match(/@|example/i), null, "no personal data in the audit");
    // owner-only exports, never overwritten; audit preservation export with digest
    const out = path.join(ls.base, "export.json"), aout = path.join(ls.base, "audit.jsonl");
    const ex = await cli(op.admin, "export", "--out", out); assert.equal(ex.exported, 0); assert.deepEqual(aclProblems(out), []);
    await assert.rejects(() => cli(op.admin, "export", "--out", out), (e) => e.code === "EEXIST");
    const ae = await cli(op.admin, "audit-export", "--out", aout); assert.deepEqual(aclProblems(aout), []);
    assert.equal(ae.sha256, crypto.createHash("sha256").update(fs.readFileSync(aout, "utf8")).digest("hex")); assert.ok(ae.rows >= 8);
    // ledger rotation through the CLI keeps the database anchor in step
    const p2 = generateKeyPair(), ls2 = { ...ls.env, N0_LEDGER_VERIFY_KEYS: `${ls.env.N0_LEDGER_VERIFY_KEYS},LEDGER02=${p2.pub}`, N0_LEDGER_SIGNING_KEYS: `${ls.env.N0_LEDGER_SIGNING_KEYS},LEDGER02=${p2.seed}` };
    await assert.rejects(() => adminRun(["ledger-rotate", "LEDGER02"], { ...env(op.admin), ...ls2 }), { code: "CONFIRMATION_REQUIRED" });
    ls2.N0_VERIFIER_URL = await fixtureVerifier(n0, { ...ls, opts: { ...ls.opts, verifyKeys: ls2.N0_LEDGER_VERIFY_KEYS } });
    assert.equal((await adminRun(["ledger-rotate", "LEDGER02", "--confirm-key-rotation"], { ...env(op.admin), ...ls2 })).rotated_to, "LEDGER02");
    assert.equal((await adminRun(["reconcile"], { ...env(op.admin), ...ls2 })).ledger_seq, 4);
    assert.equal((await adminRun(["ledger-verify"], { ...env(op.viewer), ...ls2, N0_LEDGER_SIGNING_KEYS: "" })).kid, "LEDGER02", "a VIEWER host needs only the public keys");
  } finally { await o.end(); await dropDb(n0); fs.rmSync(ls.base, { recursive: true, force: true }); }
});

test("human verification before OTP (synthetic local siteverify) and the authenticated trusted-ingress contract", async (t) => {
  const n0 = await makeN0Db(), ls = ledgerSetup(n0); await initLedger(n0, ls);
  const o = await owner(n0.ownerUrl), db = database(n0.appUrl);
  await o.query("INSERT INTO privacy_notices(purpose,version,body,created_by,status,activated_at) VALUES('WAITLIST_PROCESSING',1,'ประกาศสังเคราะห์สำหรับการทดสอบ',gen_random_uuid(),'ACTIVE',now())");
  await o.query("UPDATE platform_settings SET value='true' WHERE key='waitlist_collection_active'");
  const sends = []; otp.clear(); otp.register({ name: "probe", contact_kinds: ["EMAIL"], async send(m) { sends.push(m); } });
  // synthetic siteverify: answers by token; records what the origin sent
  const seen = []; let mode = "up";
  const fake = await new Promise((r) => { const s = http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
    const f = Object.fromEntries(new URLSearchParams(b)); seen.push(f);
    if (mode === "down") { res.writeHead(500); return res.end(); }
    const now = new Date().toISOString(), ok = { success: true, challenge_ts: now, hostname: "127.0.0.1", action: "waitlist_otp" };
    const by = { "tok-valid": ok, "tok-badhost": { ...ok, hostname: "evil.example" }, "tok-badaction": { ...ok, action: "login" }, "tok-old": { ...ok, challenge_ts: new Date(Date.now() - 600000).toISOString() }, "tok-dupl": { success: false, "error-codes": ["timeout-or-duplicate"] } };
    const key = Object.keys(by).find((k) => f.response.startsWith(k)); res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(key ? by[key] : { success: false, "error-codes": ["invalid-input-response"] }));
  }); }).listen(0, "127.0.0.1", () => r(s)); });
  const edgeKey = hex(), secret = "0x4AAAAAAA-synthetic-test-secret";
  const cfg = { origin: "http://127.0.0.1:0", trustProxy: false, edgeKey, turnstile: { secret, hostname: "127.0.0.1", action: "waitlist_otp", maxAgeSeconds: 300, verifyUrl: `http://127.0.0.1:${fake.address().port}/siteverify` } };
  const server = await new Promise((r) => { const s = createN0App(db, cfg).listen(0, "127.0.0.1", () => r(s)); }); const port = server.address().port; cfg.origin = `http://127.0.0.1:${port}`;
  const signed = (method, p, ip, extra = {}, ts = Math.floor(Date.now() / 1000), key = edgeKey) => ({ "X-FindFix-Client-IP": ip, "X-FindFix-Edge-Ts": String(ts), "X-FindFix-Edge-Sig": edgeSignature(key, String(ts), method, p, ip), ...extra });
  const post = (b, ip, extra) => raw(port, "POST", "/api/public/waitlist", b, { Origin: cfg.origin, ...signed("POST", "/api/public/waitlist", ip, extra) });
  const form = (over = {}) => ({ kind: "CONSUMER", name: "ผู้ทดสอบ", contact: `h-${hex().slice(0, 8)}@example.test`, consent_processing: true, notice_version: 1, ...over });
  try {
    await t.test("trusted ingress: unsigned, forged, expired or misdirected requests never reach a route; the signed address alone chooses the rate-limit bucket", async () => {
      const g = (h) => raw(port, "GET", "/api/public/waitlist/config", undefined, h);
      assert.equal((await g({})).status, 401); assert.equal((await g({})).data.error, "EDGE_AUTH_REQUIRED");
      assert.equal((await g({ "X-Forwarded-For": "198.51.100.7", "CF-Connecting-IP": "198.51.100.7" })).status, 401, "forged proxy headers are not trust");
      assert.equal((await g({ "X-FindFix-Client-IP": "198.51.100.7" })).status, 401, "client address without signature");
      assert.equal((await g(signed("GET", "/api/public/waitlist/config", "198.51.100.7", {}, undefined, hex()))).status, 401, "signature with another key");
      assert.equal((await g(signed("GET", "/api/public/waitlist/config", "198.51.100.7", {}, Math.floor(Date.now() / 1000) - 120))).status, 401, "expired timestamp");
      assert.equal((await g(signed("POST", "/api/public/waitlist/config", "198.51.100.7"))).status, 401, "signature for another method");
      assert.equal((await g(signed("GET", "/api/public/waitlist/manage", "198.51.100.7"))).status, 401, "signature for another path");
      assert.equal((await g({ ...signed("GET", "/api/public/waitlist/config", "198.51.100.7"), "X-FindFix-Client-IP": "198.51.100.8" })).status, 401, "address swapped after signing");
      assert.equal((await g(signed("GET", "/api/public/waitlist/config", "not-an-ip"))).status, 401);
      assert.equal((await g(signed("GET", "/api/public/waitlist/config", "198.51.100.7"))).status, 200);
      assert.equal((await raw(port, "GET", "/healthz")).status, 200, "liveness carries no data and needs no signature");
      // 20 per hour per address: A is exhausted; B is independent; A cannot escape by forging other proxy headers
      for (let i = 0; i < 20; i++) assert.equal((await post({}, "203.0.113.50")).status, 400);
      assert.equal((await post({}, "203.0.113.50")).status, 429);
      assert.equal((await post({}, "203.0.113.50", { "X-Forwarded-For": "203.0.113.51", "CF-Connecting-IP": "203.0.113.51" })).status, 429, "forged headers do not change the bucket");
      assert.equal((await post({}, "203.0.113.51")).status, 400, "another signed address has its own bucket");
      assert.equal((await post({}, "2001:db8:5:5::1")).status, 400);
    });

    await t.test("Turnstile: verified server-side before any OTP; invalid, wrong host/action, expired, duplicate, replayed or missing tokens and an unreachable service all fail closed", async () => {
      let ipn = 1; const ip = () => `198.51.100.${100 + ipn++}`;
      const expect = async (token, status, code) => { const before = sends.length; const r = await post(form(token === undefined ? {} : { turnstile_token: token }), ip()); assert.equal(r.status, status, `${token}: ${JSON.stringify(r.data)}`); if (code) assert.equal(r.data.error, code); if (status !== 202) assert.equal(sends.length, before, "no OTP was sent"); return r; };
      await expect(undefined, 403, "HUMAN_CHECK_REQUIRED"); await expect("short", 403, "HUMAN_CHECK_REQUIRED");
      await expect("tok-unknown-0001", 403, "HUMAN_CHECK_FAILED"); await expect("tok-badhost-0001", 403, "HUMAN_CHECK_FAILED"); await expect("tok-badaction-01", 403, "HUMAN_CHECK_FAILED");
      await expect("tok-old-00000001", 403, "HUMAN_CHECK_EXPIRED"); await expect("tok-dupl-0000001", 403, "HUMAN_CHECK_EXPIRED");
      const ok = await expect("tok-valid-000001", 202); assert.ok(ok.data.challenge_id); assert.equal(sends.length, 1);
      await expect("tok-valid-000001", 403, "HUMAN_CHECK_REPLAYED");
      mode = "down"; await expect("tok-valid-000002", 503, "HUMAN_CHECK_UNAVAILABLE"); mode = "up";
      const last = seen.at(-2); assert.equal(last.secret, secret); assert.match(last.remoteip, /^198\.51\.100\./, "the signed visitor address is passed to siteverify"); assert.ok(last.idempotency_key);
      // the code-confirmation step needs no new token (the OTP itself proves contact control); rate limits stay in force
      const code = sends.at(-1).code, contact = sends.at(-1).to;
      const done = await post({ ...form({ contact }), challenge_id: ok.data.challenge_id, code }, ip()); assert.equal(done.status, 201, JSON.stringify(done.data));
    });
  } finally { otp.clear(); await new Promise((r) => server.close(r)); await new Promise((r) => fake.close(r)); await db.pool.end(); await o.end(); await dropDb(n0); fs.rmSync(ls.base, { recursive: true, force: true }); }
});
