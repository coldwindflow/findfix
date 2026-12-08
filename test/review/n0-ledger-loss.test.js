"use strict";
// Review probe (FINDFIX-N0-INDEPENDENT-REVIEW P1, preserved): what happens when the erasure ledger is LOST and an older backup is restored?
// Before remediation (commit 4dc5f29, ledger v1): reconcile treated the missing file as an empty ledger and "succeeded" with the deleted person's e-mail back in the database.
// After remediation (ledger v2): the same sequence is refused (LEDGER_MISSING) and the service never starts. The executable regression with the real start-up is
// test/isolated/n0-final-remediation.test.js; this probe keeps the original reproduction steps, now on the dedicated N0 cluster.
//   node --env-file=.env --test test/review/n0-ledger-loss.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { execFileSync } = require("node:child_process");
const { Client } = require("pg");
const { database } = require("../../server/db");
const { createLedger } = require("../../server/n0-ledger");
const { reconcile } = require("../../server/n0-reconcile");
const { signedContext } = require("../../server/security-context");
const wa = require("../../server/waitlist-admin");
const { urlFor, makeN0Db, dropDb, ledgerSetup, initLedger } = require("../isolated/n0-support");
const BIN = process.env.PG_BIN || "C:/Program Files/PostgreSQL/18/bin";
test("ledger loss + older backup", async () => {
  const n0 = await makeN0Db(), ls = ledgerSetup(n0), out = [];
  const o = new Client({ connectionString: n0.ownerUrl }); await o.connect();
  const db = database(n0.appUrl), restored = n0.name + "_r";
  try {
    await initLedger(n0, ls);
    const ledger = createLedger(ls.opts); wa.setLedger(ledger);
    await o.query("INSERT INTO waitlist_entries(kind,display_name,contact_kind,contact_value,contact_hash,ref_code,manage_token_hash) VALUES('CONSUMER','ผู้ทดสอบ','EMAIL','victim@example.test',repeat('a',64),'VICTIM01',repeat('b',64))");
    const pw = new URL(n0.ownerUrl), env = { ...process.env, PGPASSWORD: decodeURIComponent(pw.password) }, args = ["-h", "127.0.0.1", "-p", pw.port, "-U", decodeURIComponent(pw.username)];
    const dump = path.join(ls.base, "old.dump"); execFileSync(path.join(BIN, "pg_dump"), [...args, "-Fc", "-d", n0.name, "-f", dump], { env });
    await db.tx(null, async (c) => { await signedContext(c, {}, { kind: "system", scope: "waitlist" }); const e = (await c.query("SELECT id,ref_code FROM waitlist_entries WHERE ref_code='VICTIM01'")).rows[0]; await wa.eraseEntry(c, e, "PLATFORM", { kind: "SYSTEM", id: null }); });
    out.push(`after delete: ledger seq=${ledger.verify().seq}`);
    fs.rmSync(ledger.file); // the ledger is lost
    const a = new Client({ connectionString: urlFor(n0.ownerUrl, "postgres") }); await a.connect(); await a.query(`CREATE DATABASE ${restored}`); await a.end();
    execFileSync(path.join(BIN, "pg_restore"), [...args, "--exit-on-error", "-d", restored, dump], { env });
    const rdb = database(urlFor(n0.appUrl, restored));
    try {
      let outcome; try { outcome = await reconcile(rdb, createLedger(ls.opts)); } catch (e) { outcome = "REFUSED " + e.code; }
      out.push(`reconcile with the lost ledger: ${typeof outcome === "string" ? outcome : JSON.stringify(outcome)}`);
      assert.equal(outcome, "REFUSED LEDGER_MISSING");
    } finally { await rdb.pool.end(); }
  } finally { console.log("PROBE-OUTPUT\n" + out.join("\n")); wa.setLedger(null); await db.pool.end(); await o.end(); await dropDb(n0, restored); await dropDb(n0); fs.rmSync(ls.base, { recursive: true, force: true }); }
});
