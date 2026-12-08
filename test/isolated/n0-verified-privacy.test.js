"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { Client, Pool } = require("pg");
const { database } = require("../../server/db");
const { createLedger } = require("../../server/n0-ledger");
const { createVerifier } = require("../../server/n0-verifier");
const { preparePrivacy, reconcile } = require("../../server/n0-reconcile");
const { signedContext } = require("../../server/security-context");
const { createOperator } = require("../../scripts/n0-provision");
const { run: adminRun } = require("../../scripts/n0-admin");
const { makeN0Db, dropDb, hex, urlFor, ledgerSetup, initLedger } = require("./n0-support");
const wa = require("../../server/waitlist-admin");
const connect = async url => { const client = new Client({ connectionString: url }); await client.connect(); return client; };
const adminEnv = (n0, ls, token) => ({
  ...ls.env, N0_ADMIN_DATABASE_URL: n0.adminUrl, N0_DATABASE_NAME: n0.name, N0_ADMIN_TOKEN: token,
});
const context = c => signedContext(c, {}, { kind: "system", scope: "waitlist" });
async function seed(c, ref) {
  const { rows: [entry] } = await c.query(`INSERT INTO waitlist_entries(kind,display_name,contact_kind,contact_value,contact_hash,ref_code)
    VALUES('CONSUMER','Synthetic applicant','EMAIL',$1,$2,$3) RETURNING id`, [ref.toLowerCase() + "@example.test", hex(), ref]);
  await c.query("INSERT INTO waitlist_consents(entry_id,purpose,status,via) VALUES($1,'WAITLIST_PROCESSING','GRANTED','FORM'),($1,'WAITLIST_MARKETING','GRANTED','FORM')", [entry.id]);
  return entry;
}
const last = async (c, ref) => (await c.query(`SELECT e.contact_value IS NOT NULL AS pii, (SELECT status FROM waitlist_consents
  WHERE entry_id=e.id AND purpose='WAITLIST_MARKETING' ORDER BY seq DESC LIMIT 1) AS marketing FROM waitlist_entries e WHERE ref_code=$1`, [ref])).rows[0];
const anchor = async c => (await c.query("SELECT value FROM n0_state WHERE key='ledger_anchor'")).rows[0].value;
async function assertBoundarySchema(c) {
  const { rows: [checks] } = await c.query(`SELECT to_regclass('public.n0_verified_ledger') IS NOT NULL AS proof_table,
    EXISTS(SELECT FROM pg_trigger WHERE tgrelid='public.waitlist_consents'::regclass AND tgname='n0_consent_ledger_guard' AND tgenabled='O') AS consent_guard,
    EXISTS(SELECT FROM pg_trigger WHERE tgrelid='public.n0_state'::regclass AND tgname='n0_privacy_applied' AND tgdeferrable AND tgenabled='O') AS transaction_guard`);
  assert.deepEqual(checks, { proof_table: true, consent_guard: true, transaction_guard: true });
}

test("N0 boundary requires independently verified proofs and gates all consent changes and anchor commits", async () => {
  const n0 = await makeN0Db(), ls = ledgerSetup(n0, { mirror: true });
  await initLedger(n0, ls);
  const owner = await connect(n0.ownerUrl), pool = new Pool({ connectionString: n0.verifierUrl });
  try {
    await assertBoundarySchema(owner);
    const { rows: [privileges] } = await owner.query(`SELECT
      has_table_privilege('findfix_app','n0_verified_ledger','INSERT') AS runtime_attests,
      has_table_privilege('findfix_n0_admin','n0_verified_ledger','INSERT') AS admin_attests,
      has_table_privilege('findfix_app','n0_state','UPDATE') AS runtime_advances_directly,
      has_table_privilege('findfix_n0_admin','n0_state','UPDATE') AS admin_advances_directly,
      has_table_privilege('findfix_n0_verifier','waitlist_entries','SELECT') AS verifier_reads_pii,
      has_table_privilege('findfix_n0_verifier','n0_verified_ledger','INSERT') AS verifier_attests`);
    assert.deepEqual(privileges, { runtime_attests: false, admin_attests: false, runtime_advances_directly: false,
      admin_advances_directly: false, verifier_reads_pii: false, verifier_attests: true });
    const ref = "VERIFY01";
    await seed(owner, ref);
    const token = await createOperator({ N0_OWNER_DATABASE_URL: n0.ownerUrl }, "synthetic-privacy-admin", "ADMIN");
    const viewToken = await createOperator({ N0_OWNER_DATABASE_URL: n0.ownerUrl }, "synthetic-privacy-viewer", "VIEWER");
    await assert.rejects(() => adminRun(["withdraw-marketing","--ref",ref], adminEnv(n0, ls, viewToken)), { code: "DENIED" });
    await adminRun(["withdraw-marketing","--ref",ref], adminEnv(n0, ls, token));
    assert.deepEqual(await last(owner, ref), { pii: true, marketing: "WITHDRAWN" });
    const proof = (await pool.query("SELECT seq::int,head,op,ref FROM n0_verified_ledger")).rows[0];
    const applied = await anchor(owner);
    assert.deepEqual(proof, { seq: 2, head: applied.head, op: "mk_withdraw", ref });
    await adminRun(["withdraw-marketing","--ref",ref], adminEnv(n0, ls, token));
    assert.deepEqual(await anchor(owner), applied);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM n0_verified_ledger")).rows[0].n, 1);
    const reader = createLedger({ ...ls.opts, signingKeys: [] });
    const sync = createVerifier(pool, reader);
    await sync(); // legitimate replay is idempotent at the verifier
    const contents = fs.readFileSync(reader.file, "utf8");
    const lines = contents.trimEnd().split("\n");
    const record = JSON.parse(lines[1]);
    for (const invalid of [{ ...record, sig: "0".repeat(128) }, { ...record, how: "RETENTION" }]) {
      try {
        fs.writeFileSync(reader.file, lines[0] + "\n" + JSON.stringify(invalid) + "\n");
        await assert.rejects(sync, { code: "LEDGER_TAMPERED" });
        assert.deepEqual(await anchor(owner), applied);
      } finally { fs.writeFileSync(reader.file, contents); }
    }
  } finally { await pool.end(); await owner.end(); await dropDb(n0); }
});

test("verified withdrawal and deletion survive a restored dump; an interrupted verifier leaves processing fail closed", async () => {
  const n0 = await makeN0Db(), ls = ledgerSetup(n0, { mirror: true });
  await initLedger(n0, ls);
  const owner = await connect(n0.ownerUrl), db = database(n0.appUrl), ledger = createLedger(ls.opts);
  const restoreName = n0.name + "_verified_restore";
  const pg = new URL(n0.ownerUrl), options = { env: { ...process.env, PGPASSWORD: decodeURIComponent(pg.password) } };
  const args = ["-h", pg.hostname, "-p", pg.port, "-U", pg.username];
  const tool = name => path.join(process.env.PG_BIN, name);
  const dump = path.join(ls.base, "before-privacy-operations.dump");
  try {
    await seed(owner,"RECOVER1");
    await seed(owner,"RECOVER2");
    execFileSync(tool("pg_dump"), [...args,"-Fc","-d",n0.name,"-f",dump], options);
    const token = await createOperator({ N0_OWNER_DATABASE_URL: n0.ownerUrl }, "synthetic-admin", "ADMIN");
    await adminRun(["withdraw-marketing","--ref","RECOVER1"], adminEnv(n0, ls, token));
    const checkpointBeforeFailure = fs.readFileSync(ledger.checkpoint);
    const verifierUnavailable = createLedger({ ...ls.opts, attest: async () => {
      throw Object.assign(new Error("verifier unavailable"), { code: "N0_LEDGER_VERIFIER_UNAVAILABLE" });
    } });
    wa.setLedger(verifierUnavailable);
    await assert.rejects(() => db.tx(null, async c => {
      await context(c);
      await wa.preparePrivacy(c, { recover: true });
      const { rows: [entry] } = await c.query("SELECT id,ref_code FROM waitlist_entries WHERE ref_code='RECOVER2' FOR UPDATE");
      await wa.eraseEntry(c, entry, "SUBJECT", { kind: "SYSTEM", id: null });
    }), { code: "N0_LEDGER_VERIFIER_UNAVAILABLE" });
    assert.equal((await anchor(owner)).seq, 2, "database transaction rolled back");
    assert.equal(ledger.verify().seq, 3, "durable ledger kept the erasure request");
    await assert.rejects(() => db.tx(null, async c => {
      await context(c);
      await preparePrivacy(c, ledger);
    }), { code: "N0_PRIVACY_RECOVERY_REQUIRED" });
    fs.writeFileSync(ledger.checkpoint, checkpointBeforeFailure); // both signed copies survived a crash before checkpoint replacement
    const outcome = await reconcile(db, ledger); assert.equal(outcome.erased_reapplied, 1);
    assert.deepEqual(await last(owner, "RECOVER2"), { pii: false, marketing: "WITHDRAWN" });

    const root = await connect(urlFor(n0.ownerUrl,"postgres"));
    try { await root.query(`CREATE DATABASE ${restoreName}`); } finally { await root.end(); }
    execFileSync(tool("pg_restore"), [...args,"--exit-on-error","-d",restoreName,dump], options);
    const restored = await connect(urlFor(n0.ownerUrl, restoreName)), restoredDb = database(urlFor(n0.appUrl, restoreName));
    try {
      assert.deepEqual(await last(restored,"RECOVER1"),{ pii:true, marketing:"GRANTED" });
      assert.deepEqual(await last(restored,"RECOVER2"),{ pii:true, marketing:"GRANTED" });
      const recovered = await reconcile(restoredDb, ledger);
      assert.deepEqual([recovered.marketing_withdrawn_reapplied,recovered.erased_reapplied],[1,1]);
      assert.deepEqual(await last(restored,"RECOVER1"),{ pii:true, marketing:"WITHDRAWN" });
      assert.deepEqual(await last(restored,"RECOVER2"),{ pii:false, marketing:"WITHDRAWN" });
      assert.equal((await reconcile(restoredDb,ledger)).records_applied,0);
      assert.equal((await anchor(restored)).head,ledger.verify().head);
    } finally { await restored.end(); await restoredDb.pool.end(); }
  } finally {
    wa.setLedger(null);
    await db.pool.end();
    await owner.end();
    await dropDb(n0, restoreName);
    await dropDb(n0);
  }
});
