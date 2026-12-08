"use strict";
// FINDFIX-N0-HARDENING-001 (synthetic data, disposable databases): dedicated-database isolation, restricted administration, retention without traffic, the external erasure ledger and
// reconciliation after restoring an older backup, fail-closed start-up, OTP single use under concurrency, Secure cookies.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn, execFileSync, fork } = require("node:child_process");
const { Client } = require("pg");
const { createOperator } = require("../../scripts/n0-provision");
const { makeN0Db, dropDb: dropN0, ledgerSetup, initLedger, appendAtHead, keyPairs, keyOpts } = require("./n0-support");
const { run: adminRun } = require("../../scripts/n0-admin");
const { database } = require("../../server/db");
const { createN0App } = require("../../server/n0");
const { createLedger } = require("../../server/n0-ledger");
const { reconcile } = require("../../server/n0-reconcile");
const { startMaintenance } = require("../../server/n0-maintenance");
const { isolationProblems } = require("../../server/n0-privileges");
const { preflight } = require("../../server/n0-main");
const { signedContext } = require("../../server/security-context");
const wa = require("../../server/waitlist-admin");
const { otp } = require("../../server/integrations");

const BIN = process.env.PG_BIN || "C:/Program Files/PostgreSQL/18/bin";
const hex = () => crypto.randomBytes(32).toString("hex");
const raw = (port, method, p, body, headers = {}) => new Promise((resolve) => {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const r = http.request({ host: "127.0.0.1", port, method, path: p, headers: { ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}), ...headers } }, (res) => { let d = ""; res.on("data", (c) => (d += c)); res.on("end", () => { let j = null; try { j = JSON.parse(d); } catch {} resolve({ status: res.statusCode, data: j, headers: res.headers }); }); });
  r.on("error", (e) => resolve({ status: "ERR " + e.code })); if (payload) r.write(payload); r.end();
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const urlFor = (base, name) => { const u = new URL(base); u.pathname = "/" + name; return u.href; };

const dropDb = (name) => dropN0(t0, name); let t0;
const owner = async (n0) => { const c = new Client({ connectionString: n0.ownerUrl }); await c.connect(); return c; };
async function openCollection(c) {
  await c.query("INSERT INTO privacy_notices(purpose,version,body,created_by,status,activated_at) VALUES('WAITLIST_PROCESSING',1,'ประกาศสังเคราะห์สำหรับการทดสอบ',gen_random_uuid(),'ACTIVE',now()),('WAITLIST_MARKETING',1,'ขอความยินยอมสังเคราะห์สำหรับการทดสอบ',gen_random_uuid(),'ACTIVE',now())");
  await c.query("UPDATE platform_settings SET value='true' WHERE key='waitlist_collection_active'");
}

test("N0 hardening", async (t) => {
  const n0 = await makeN0Db(); t0 = n0;
  const ls = ledgerSetup(n0), dir = ls.opts.dir; await initLedger(n0, ls);
  const o = await owner(n0), db = database(n0.appUrl);
  const codes = new Map(); otp.clear(); otp.register({ name: "probe", contact_kinds: ["EMAIL"], async send(m) { codes.set(m.challenge_id, m.code); } });
  const cfg = { origin: "http://127.0.0.1:0", trustProxy: ["loopback"] };
  const server = await new Promise((r) => { const s = createN0App(db, cfg).listen(0, "127.0.0.1", () => r(s)); }); const port = server.address().port; cfg.origin = `http://127.0.0.1:${port}`;
  const post = (p, b, ip = "198.51.100.1") => raw(port, "POST", p, b, { Origin: cfg.origin, "X-Forwarded-For": ip });
  let pv = 1; // current processing-notice version (non-draft notices are immutable: a newer version replaces, never re-activates, an older one)
  const form = (c, over = {}) => ({ kind: "CONSUMER", name: "ผู้ทดสอบ", contact: c, consent_processing: true, notice_version: pv, ...over });
  let ip = 10;
  const register = async (contact, over = {}) => { const a = `198.51.100.${ip++}`; const r1 = await post("/api/public/waitlist", form(contact, over), a); assert.equal(r1.status, 202, JSON.stringify(r1.data)); return post("/api/public/waitlist", { ...form(contact, over), challenge_id: r1.data.challenge_id, code: codes.get(r1.data.challenge_id) }, a); };
  const manage = (b) => post("/api/public/waitlist/manage", b, `198.51.100.${ip++}`);
  const ledger = createLedger(ls.opts);
  try {
    await openCollection(o);

    await t.test("isolation: the runtime role reaches ONLY the N0 tables, with or without the signing key; owner-only things stay owner-only", async () => {
      assert.deepEqual(await isolationProblems(db.pool), []);
      const probe = async (sql, ctx) => { const c = new Client({ connectionString: n0.appUrl }); await c.connect(); try { await c.query("BEGIN"); if (ctx) await signedContext(c, {}, ctx); await c.query(sql); await c.query("ROLLBACK"); return "ALLOWED"; } catch (e) { return e.code; } finally { await c.end(); } };
      for (const tb of ["tenants", "users", "sessions", "memberships", "customers", "jobs", "documents", "payments", "notifications", "outbox", "audit_log", "platform_admins", "n0_operators", "tracking_links"]) {
        assert.equal(await probe(`SELECT 1 FROM public."${tb}" LIMIT 1`), "42501", `${tb} (no context)`);
        for (const ctx of [{ kind: "system", scope: "notify" }, { kind: "system", scope: "waitlist" }, { kind: "auth", scope: "login" }, { kind: "platform", scope: "platform-login" }]) assert.equal(await probe(`SELECT 1 FROM public."${tb}" LIMIT 1`, ctx), "42501", `${tb} with minted ${ctx.kind}/${ctx.scope}`);
      }
      for (const sql of ["UPDATE platform_settings SET value='true' WHERE key='network_active'", "UPDATE platform_settings SET value='true' WHERE key='waitlist_collection_active'", "INSERT INTO privacy_notices(purpose,version,body,created_by) VALUES('WAITLIST_PROCESSING',9,'0123456789',gen_random_uuid())", "UPDATE privacy_notices SET status='RETIRED'", "DELETE FROM waitlist_entries", "DELETE FROM waitlist_consents", "UPDATE n0_identity SET id=gen_random_uuid()", "INSERT INTO n0_operators(name,role,token_hash) VALUES('x1','ADMIN',repeat('a',64))", "UPDATE n0_admin_audit SET outcome='OK'", "DELETE FROM n0_admin_audit", "CREATE TABLE x(a int)", "DROP TABLE waitlist_entries"])
        assert.notEqual(await probe(sql, { kind: "system", scope: "waitlist" }), "ALLOWED", sql);
      assert.equal(await probe("SELECT 1 FROM waitlist_entries LIMIT 1", { kind: "system", scope: "waitlist" }), "ALLOWED", "what N0 needs still works");
      assert.equal((await o.query("SELECT count(*)::int n FROM tenants")).rows[0].n, 0, "no tenant data was seeded");
    });

    await t.test("fail closed: wrong database identity, wrong database name or an over-privileged role stop the process before it serves", async () => {
      const good = { databaseName: n0.name, identityId: n0.identity };
      await assert.doesNotReject(() => preflight(db, good));
      await assert.rejects(() => preflight(db, { ...good, identityId: crypto.randomUUID() }), /identity mismatch/);
      await assert.rejects(() => preflight(db, { ...good, databaseName: "findfix_n0_other" }), /unexpected database/);
      await o.query("GRANT SELECT ON TABLE public.tenants TO findfix_app");
      try { await assert.rejects(() => preflight(db, good), /over-privileged/); } finally { await o.query("REVOKE ALL ON TABLE public.tenants FROM findfix_app"); }
      await assert.doesNotReject(() => preflight(db, good));
    });

    const op = { admin: await createOperator({ N0_OWNER_DATABASE_URL: n0.ownerUrl }, "ops-admin", "ADMIN"), viewer: await createOperator({ N0_OWNER_DATABASE_URL: n0.ownerUrl }, "ops-viewer", "VIEWER") };
    const env = (token) => ({ N0_ADMIN_DATABASE_URL: n0.adminUrl, N0_DATABASE_NAME: n0.name, N0_ADMIN_TOKEN: token, ...ls.env });
    const cli = (token, ...argv) => adminRun(argv, env(token));
    const audits = async () => (await o.query("SELECT operator,action,outcome FROM n0_admin_audit ORDER BY seq")).rows.map((r) => `${r.operator}:${r.action}:${r.outcome}`);

    await t.test("restricted administration: authentication, roles, confirmation, audit (no personal data), append-only audit", async () => {
      await assert.rejects(() => cli(undefined, "stats"), { code: "DENIED" }); await assert.rejects(() => cli("n0op_wrong", "stats"), { code: "DENIED" });
      await assert.rejects(() => adminRun(["stats"], { ...env(op.admin), N0_IDENTITY_ID: crypto.randomUUID() }), { code: "IDENTITY_MISMATCH" });
      await assert.rejects(() => adminRun(["stats"], { ...env(op.admin), N0_ADMIN_DATABASE_URL: urlFor(n0.adminUrl, "postgres") }), { code: "WRONG_DATABASE" });
      assert.equal((await cli(op.admin, "stats")).totals.entries, 0); assert.ok((await cli(op.viewer, "readiness")).checks.length > 3);
      for (const c of [["stats"], ["export", "--out", path.join(ls.base, "x.json")], ["purge", "--days", "30", "--statuses", "CLOSED"], ["collection", "off"], ["maintenance"], ["reconcile"], ["notice-activate", crypto.randomUUID()]]) await assert.rejects(() => cli(op.viewer, ...c), { code: "DENIED" }, c[0]);
      await assert.rejects(() => cli(op.admin, "collection", "on"), { code: "CONFIRMATION_REQUIRED" });
      await assert.rejects(() => cli(op.admin, "collection", "on", "--confirm-founder-approval"), { code: "CONFIRMATION_REQUIRED" }, "the approval reference is required");
      await o.query("UPDATE privacy_notices SET status='RETIRED' WHERE purpose='WAITLIST_PROCESSING'");
      await assert.rejects(() => cli(op.admin, "collection", "on", "--confirm-founder-approval", "D-2026-12-02"), { code: "PRIVACY_NOTICE_NOT_ACTIVE" });
      assert.deepEqual((await cli(op.admin, "collection", "off")), { waitlist_collection_active: false });
      const draft = path.join(ls.base, "notice.txt"); fs.writeFileSync(draft, "ประกาศความเป็นส่วนตัวฉบับร่างสังเคราะห์");
      const d = await cli(op.admin, "notice-draft", "WAITLIST_PROCESSING", draft); assert.equal(d.version, 2);
      assert.equal((await cli(op.admin, "notice-activate", d.id)).status, "ACTIVE"); pv = 2;
      assert.equal((await o.query("SELECT version FROM privacy_notices WHERE purpose='WAITLIST_PROCESSING' AND status='ACTIVE'")).rows[0].version, 2);
      await assert.rejects(() => o.query("UPDATE privacy_notices SET status='ACTIVE' WHERE purpose='WAITLIST_PROCESSING' AND version=1"), /N0_NOTICE_IMMUTABLE/, "a retired notice never comes back");
      assert.deepEqual((await cli(op.admin, "collection", "on", "--confirm-founder-approval", "D-2026-12-02")), { waitlist_collection_active: true });
      const log = await audits();
      for (const x of ["unknown:stats:DENIED", "ops-viewer:stats:DENIED", "ops-viewer:export:DENIED", "ops-admin:collection_on:FAILED", "ops-admin:collection_off:OK", "ops-admin:notice-activate:OK", "ops-admin:collection_open:OK"]) assert.ok(log.includes(x), x);
      const trail = (await o.query("SELECT detail FROM n0_admin_audit")).rows;
      const scannable = trail.map(({ detail }) => {
        if (!Object.hasOwn(detail, "notice")) return detail;
        // The audit includes a reference to the notice it changed. An all-digit UUID segment is not a phone number.
        const { notice, ...rest } = detail;
        assert.equal(notice, d.id, "audit references the notice operated on");
        return rest;
      });
      assert.equal(JSON.stringify(scannable).match(/@|\d{9,}/), null, "no personal data in the audit trail");
      await assert.rejects(() => o.query("UPDATE n0_admin_audit SET outcome='OK'"), /append|guard|not allowed|immutable/i); await assert.rejects(() => o.query("DELETE FROM n0_admin_audit"));
    });

    await t.test("registration works with the ledger: consent, withdrawal, export, deletion; every deletion and marketing change is recorded without personal data", async () => {
      wa.setLedger(ledger);
      const a = await register(`a-${hex().slice(0, 6)}@example.test`), b = await register(`b-${hex().slice(0, 6)}@example.test`, { consent_marketing: true, marketing_notice_version: 1 });
      assert.equal(a.status, 201); assert.equal(b.status, 201);
      assert.equal((await manage({ manage_code: b.data.manage_code, action: "withdraw_marketing" })).data.marketing_consent, false);
      assert.equal((await manage({ manage_code: a.data.manage_code, action: "export" })).data.entry.kind, "CONSUMER");
      assert.deepEqual((await manage({ manage_code: a.data.manage_code, action: "delete" })).data, { deleted: true });
      const l = ledger.verify(); assert.deepEqual(l.records.map((r) => [r.op, r.how]), [["mk_withdraw", "SUBJECT"], ["erase", "SUBJECT"]]);
      assert.equal(JSON.stringify(l.records).match(/@|example/), null, "the ledger holds only reference codes");
      assert.equal((await o.query("SELECT value->>'seq' s FROM n0_state WHERE key='ledger_anchor'")).rows[0].s, "3", "genesis + two operations");
      t.refs = { a: a.data.ref_code, b: b.data.ref_code };
    });

    await t.test("the ledger is tamper-evident, never torn and safe for concurrent writers", async () => {
      const l2 = ledgerSetup(n0), L = createLedger(l2.opts); L.init(n0.identity);
      for (let i = 0; i < 3; i++) appendAtHead(L, "erase", `REF0000${i}`.slice(0, 8).toUpperCase());
      const file = L.file, original = fs.readFileSync(file, "utf8"), lines = original.split("\n").filter(Boolean); // [genesis, r1, r2, r3]
      assert.throws(() => createLedger({ ...l2.opts, ...keyOpts(keyPairs(), []) }).verify(), { code: "LEDGER_TAMPERED" }, "another key cannot validate it");
      const bad = (text, code) => { fs.writeFileSync(file, text); assert.throws(() => L.verify(), { code }); assert.throws(() => L.append("erase", "ABCDEFGH", "SUBJECT")); fs.writeFileSync(file, original); };
      const j = (a) => a.join("\n") + "\n";
      bad(j([lines[0], lines[1], lines[3]]), "LEDGER_TAMPERED"); bad(j([lines[0], lines[1].replace("SUBJECT", "PLATFORM"), ...lines.slice(2)]), "LEDGER_TAMPERED"); bad(j([lines[0], lines[2], lines[1], lines[3]]), "LEDGER_TAMPERED");
      bad(j(lines.slice(1)), "LEDGER_TAMPERED"); bad(original.slice(0, -5), "LEDGER_TORN_WRITE"); bad(original + "not json\n", "LEDGER_MALFORMED"); bad("", "LEDGER_EMPTY");
      assert.equal(L.verify().seq, 4); assert.equal(L.verify().records.length, 3); assert.throws(() => L.append("erase", "bad", "SUBJECT"), { code: "LEDGER_INVALID_RECORD" });
      const child = path.join(l2.base, "w.js"); fs.writeFileSync(child, `const { createLedger } = require(${JSON.stringify(path.resolve("server/n0-ledger.js"))}); const L = createLedger(${JSON.stringify(l2.opts)}); for (let i = 0; i < 25; i++) for (;;) { const st = L.verify(); try { L.append("erase", process.argv[2] + String(i).padStart(7, "0").slice(-7), "SUBJECT", { genesis: st.genesisSig, seq: st.seq, head: st.head }); break; } catch (e) { if (e.code !== "LEDGER_AHEAD") throw e; } }`);
      await Promise.all(["A", "B", "C", "D"].map((x) => new Promise((res, rej) => fork(child, [x]).on("exit", (c) => (c === 0 ? res() : rej(new Error("writer failed")))))));
      assert.equal(L.verify().seq, 104, "four concurrent writers, one unbroken chain (genesis + 3 + 100)");
    });

    await t.test("restoring an OLDER backup cannot resurrect deleted data: the ledger is reconciled, repeatedly and after a failed attempt; a failed reconciliation blocks service", async () => {
      // 'older backup' = a dump taken BEFORE the privacy operations below
      const pre = await register(`c-${hex().slice(0, 6)}@example.test`, { consent_marketing: true, marketing_notice_version: 1 }), pre2 = await register(`d-${hex().slice(0, 6)}@example.test`);
      const dump = path.join(ls.base, "older.dump"), pw = new URL(n0.ownerUrl); const penv = { ...process.env, PGPASSWORD: decodeURIComponent(pw.password) };
      const pgArgs = ["-h", "127.0.0.1", "-p", pw.port || "5432", "-U", decodeURIComponent(pw.username)];
      execFileSync(path.join(BIN, "pg_dump"), [...pgArgs, "-Fc", "-d", n0.name, "-f", dump], { env: penv });
      // privacy operations AFTER that backup
      assert.deepEqual((await manage({ manage_code: pre.data.manage_code, action: "delete" })).data, { deleted: true });
      const refs = t.refs; assert.ok(refs.a && refs.b);
      await o.query("UPDATE waitlist_entries SET status='CLOSED',created_at=now()-interval '100 days' WHERE ref_code=$1", [pre2.data.ref_code]);
      const purged = await db.tx(null, async (c) => { await signedContext(c, {}, { kind: "system", scope: "waitlist" }); return wa.purge(c, { days: 30, statuses: ["CLOSED"] }, { kind: "SYSTEM", id: null }); });
      assert.equal(purged.purged, 1);
      // restore the older dump into a new database (as an operator would), then reconcile
      const restored = n0.name + "_r"; const adm = new Client({ connectionString: urlFor(n0.ownerUrl, "postgres") }); await adm.connect(); await adm.query(`CREATE DATABASE ${restored}`); await adm.end();
      execFileSync(path.join(BIN, "pg_restore"), [...pgArgs, "--exit-on-error", "-d", restored, dump], { env: penv });
      const rdb = database(urlFor(n0.appUrl, restored)), rown = new Client({ connectionString: urlFor(n0.ownerUrl, restored) }); await rown.connect();
      try {
        const live = async (ref) => (await rown.query("SELECT display_name IS NOT NULL AS pii, erased_at FROM waitlist_entries WHERE ref_code=$1", [ref])).rows[0];
        assert.equal((await live(pre.data.ref_code)).pii, true, "before reconciliation the older backup still holds the deleted person (this is the risk)");
        assert.equal((await live(pre2.data.ref_code)).pii, true);
        // a failed reconciliation (tampered ledger) changes nothing and throws
        const file = path.join(dir, "erasures.ledger"), good = fs.readFileSync(file, "utf8"); fs.writeFileSync(file, good.replace('"SUBJECT"', '"PLATFORM"'));
        await assert.rejects(() => reconcile(rdb, ledger), { code: "LEDGER_TAMPERED" }); assert.equal((await live(pre.data.ref_code)).pii, true);
        fs.writeFileSync(file, good);
        const r1 = await reconcile(rdb, ledger);
        assert.equal(r1.erased_reapplied >= 2, true, JSON.stringify(r1)); assert.equal((await live(pre.data.ref_code)).pii, false); assert.equal((await live(pre2.data.ref_code)).pii, false);
        const mk = async (ref) => (await rown.query("SELECT k.status FROM waitlist_consents k JOIN waitlist_entries e ON e.id=k.entry_id WHERE e.ref_code=$1 AND k.purpose='WAITLIST_MARKETING' ORDER BY k.seq DESC LIMIT 1", [ref])).rows[0]?.status;
        assert.equal(await mk(refs.b), "WITHDRAWN", "a marketing withdrawal made after the backup is re-applied too");
        const r2 = await reconcile(rdb, ledger); assert.deepEqual([r2.erased_reapplied, r2.marketing_withdrawn_reapplied], [0, 0], "repeated replay changes nothing");
        // ledger truncated: refused by its independent checkpoint before the database is consulted
        const short = good.split("\n").filter(Boolean).slice(0, 2).join("\n") + "\n"; fs.writeFileSync(file, short);
        await assert.rejects(() => reconcile(rdb, createLedger(ls.opts)), { code: "LEDGER_STALE" }); fs.writeFileSync(file, good);
      } finally { await rdb.pool.end(); await rown.end(); await dropDb(restored); }
    });

    await t.test("the real start-up refuses to serve when reconciliation fails and serves after it succeeds (spawned n0-main)", async () => {
      const lp = 3400 + Math.floor(Math.random() * 90), sdir = fs.mkdtempSync(path.join(os.tmpdir(), "n0-start-"));
      const mk = (extra = {}) => ({ PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, USERDOMAIN: process.env.USERDOMAIN, USERNAME: process.env.USERNAME, NODE_ENV: "development", N0_PUBLIC_ORIGIN: `http://127.0.0.1:${lp}`, N0_LISTEN_PORT: String(lp), DATABASE_URL: n0.appUrl, N0_DATABASE_NAME: n0.name, CONTEXT_SIGNING_KEY: process.env.CONTEXT_SIGNING_KEY, TRACKING_LINK_KEY: hex(), N0_MAINTENANCE_MS: "100000", ...ls.env, ...extra });
      const start = (e) => { const p = spawn(process.execPath, [path.resolve("server/n0-main.js")], { env: e, stdio: "pipe" }); p.out = ""; p.stdout.on("data", (d) => (p.out += d)); p.stderr.on("data", (d) => (p.out += d)); p.done = new Promise((r) => p.on("exit", (c) => r(c))); return p; };
      const exits = async (p, why) => assert.equal(await Promise.race([p.done, sleep(10000).then(() => "STILL RUNNING")]), 1, why);
      fs.writeFileSync(path.join(sdir, "erasures.ledger"), fs.readFileSync(ledger.file, "utf8").replace("SUBJECT", "PLATFORM"));
      let p = start(mk({ N0_LEDGER_DIR: sdir })); await exits(p, "tampered ledger: the process exits"); assert.equal((await raw(lp, "GET", "/healthz")).status.toString().startsWith("ERR"), true, "and never listens");
      assert.equal(p.out.includes("LEDGER_TAMPERED"), true, p.out);
      p = start(mk({ N0_IDENTITY_ID: crypto.randomUUID() })); await exits(p, "wrong identity: the process exits");
      p = start(mk({ N0_LEDGER_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "n0-empty-")) })); await exits(p, "missing ledger: never a fresh installation"); assert.equal(p.out.includes("LEDGER_MISSING"), true, p.out);
      const other = ledgerSetup(n0); createLedger(other.opts).init(n0.identity); // a NEW ledger for the same identity (what an operator might do after losing the original)
      p = start(mk(other.env)); await exits(p, "re-initialised ledger: refused by the database binding"); assert.equal(p.out.includes("LEDGER_BINDING_MISMATCH"), true, p.out);
      p = start(mk()); let up = false; for (let i = 0; i < 40 && !up; i++) { await sleep(250); up = (await raw(lp, "GET", "/healthz")).status === 200; }
      try { assert.equal(up, true, p.out); assert.equal((await raw(lp, "GET", "/api/public/waitlist/config")).status, 200); } finally { p.kill(); await p.done; }
    });

    await t.test("retention cleanup runs from the scheduler WITHOUT any incoming traffic; only explicit configuration purges personal data", async () => {
      await o.query("DELETE FROM auth_limits"); await o.query("DELETE FROM waitlist_challenges");
      await o.query("INSERT INTO waitlist_challenges(id,contact_hash,code_hash,expires_at) VALUES(gen_random_uuid(),repeat('a',64),repeat('b',64),now()-interval '1 hour'),(gen_random_uuid(),repeat('c',64),repeat('d',64),now()+interval '1 hour')");
      await o.query("INSERT INTO auth_limits(key_hash,attempts,expires_at) VALUES(repeat('1',64),3,now()-interval '1 second'),(repeat('2',64),1,now()+interval '1 hour')");
      const old = await register(`old-${hex().slice(0, 6)}@example.test`); await o.query("UPDATE waitlist_entries SET status='CLOSED',created_at=now()-interval '400 days' WHERE ref_code=$1", [old.data.ref_code]);
      const logs = []; const stop = startMaintenance(db, { retention: null, everyMs: 120, log: (...a) => logs.push(a) });
      await sleep(900); stop();
      assert.equal((await o.query("SELECT count(*)::int n FROM waitlist_challenges WHERE expires_at<=now()")).rows[0].n, 0, "expired OTP challenges removed");
      assert.equal((await o.query("SELECT count(*)::int n FROM waitlist_challenges")).rows[0].n, 1, "the live challenge is kept");
      assert.equal((await o.query("SELECT count(*)::int n FROM auth_limits WHERE key_hash=repeat('1',64)")).rows[0].n, 0, "expired rate-limit counter removed deterministically"); assert.equal((await o.query("SELECT count(*)::int n FROM auth_limits WHERE key_hash=repeat('2',64)")).rows[0].n, 1);
      assert.equal((await o.query("SELECT display_name IS NOT NULL p FROM waitlist_entries WHERE ref_code=$1", [old.data.ref_code])).rows[0].p, true, "no retention period configured: personal data is NOT purged");
      const before = ledger.verify().seq;
      const stop2 = startMaintenance(db, { retention: { days: 30, statuses: ["CLOSED"] }, everyMs: 120, log: () => {} }); await sleep(900); stop2();
      assert.equal((await o.query("SELECT display_name IS NULL p FROM waitlist_entries WHERE ref_code=$1", [old.data.ref_code])).rows[0].p, true, "configured retention purges");
      assert.equal(ledger.verify().seq > before, true, "the purge is in the ledger");
      assert.ok((await audits()).includes("scheduler:maintenance:OK"));
    });

    await t.test("OTP: a code is single-use under concurrent verification, attempts are capped, sends are rate-limited per contact and per hour", async () => {
      const c1 = `race-${hex().slice(0, 6)}@example.test`, a = "203.0.113.9"; const ch = (await post("/api/public/waitlist", form(c1), a)).data.challenge_id, code = codes.get(ch);
      const par = await Promise.all(Array.from({ length: 12 }, () => post("/api/public/waitlist", { ...form(c1), challenge_id: ch, code }, a)));
      assert.equal(par.filter((r) => r.status === 201 && r.data.manage_code).length, 1, "exactly one success"); assert.equal((await o.query("SELECT count(*)::int n FROM waitlist_entries WHERE contact_value=$1", [c1])).rows[0].n, 1);
      const c2 = `gap-${hex().slice(0, 6)}@example.test`; assert.equal((await post("/api/public/waitlist", form(c2), "203.0.113.20")).status, 202);
      const again = await post("/api/public/waitlist", form(c2), "203.0.113.21"); assert.equal(again.status, 429, "30-second cool-down per contact, whatever the address"); assert.ok(Number(again.headers["retry-after"]) >= 1);
      await o.query("DELETE FROM auth_limits"); process.env.N0_OTP_HOURLY_CAP = "3";
      try { const rs = []; for (let i = 0; i < 5; i++) rs.push((await post("/api/public/waitlist", form(`h${i}-${hex().slice(0, 5)}@example.test`), `203.0.114.${i}`)).status); assert.deepEqual(rs, [202, 202, 202, 429, 429], "hourly cap protects against a day-long exhaustion"); } finally { delete process.env.N0_OTP_HOURLY_CAP; await o.query("DELETE FROM auth_limits"); }
    });

    await t.test("kill switch: off closes collection at once; the CLI shows a clean readiness report", async () => {
      await cli(op.admin, "collection", "off");
      assert.deepEqual((await raw(port, "GET", "/api/public/waitlist/config")).data, { open: false, reason: "COLLECTION_NOT_ACTIVE" });
      assert.equal((await post("/api/public/waitlist", form(`k-${hex().slice(0, 6)}@example.test`), "203.0.115.1")).status, 403);
      const rd = await cli(op.viewer, "readiness"); const by = (n) => rd.checks.find((c) => c.name.startsWith(n));
      assert.equal(by("no Core/tenant data").ok, true); assert.equal(by("runtime role limited").ok, true);
    });
  } finally {
    otp.clear(); wa.setLedger(null);
    await new Promise((r) => server.close(r)); await db.pool.end(); await o.end(); await dropDb(n0.name); fs.rmSync(ls.base, { recursive: true, force: true });
  }
});

test("Secure session cookies when the public origin is https (application, network and platform sessions)", async () => {
  const { createApp } = require("../../server/app"), { config } = require("../../server/config");
  const { harness } = require("../integration/helpers");
  const h = await harness();
  const settings = config(), db = database(settings.databaseUrl);
  const u = await h.register("sc");
  const s2 = await new Promise((r) => { const s = http.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
  const origin = `https://127.0.0.1:${s2}`, srv = await new Promise((r) => { const s = createApp(db, { ...settings, origin }).listen(s2, "127.0.0.1", () => r(s)); });
  try {
    const login = await raw(s2, "POST", "/api/login", { email: u.email, password: "Synthetic-password-123" }, { Origin: origin, Host: `127.0.0.1:${s2}` });
    assert.equal(login.status, 201, JSON.stringify(login.data)); assert.match(login.headers["set-cookie"][0], /; Secure(;|$)/);
    const net = await raw(s2, "POST", "/api/network/register", { email: `sc-${hex().slice(0, 6)}@example.test`, password: "Synthetic-password-123", name: "N", role: "consumer" }, { Origin: origin, "X-Actor": "network", Host: `127.0.0.1:${s2}` });
    assert.equal(net.status, 201, JSON.stringify(net.data)); assert.match(net.headers["set-cookie"].join(";"), /ff_network=[^;]*;[^]*Secure/);
    const plain = await h.request("POST", "/api/login", { email: u.email, password: "Synthetic-password-123" }); assert.equal(plain.status, 201);
    const hdr = (await fetch(`${settings.origin}/api/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: settings.origin }, body: JSON.stringify({ email: u.email, password: "Synthetic-password-123" }) })).headers.get("set-cookie");
    assert.doesNotMatch(hdr, /Secure/, "local http development keeps working");
  } finally { await new Promise((r) => srv.close(r)); await db.pool.end(); await h.close(); }
});
