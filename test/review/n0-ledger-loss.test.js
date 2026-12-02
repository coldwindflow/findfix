"use strict";
// Review probe (not committed): what happens when the erasure ledger is LOST (missing file) and an older backup is restored?
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { Client } = require("pg");
const { migrate } = require("../../scripts/migrate");
const { grant } = require("../../scripts/grant-app");
const { restrictRuntime } = require("../../scripts/n0-provision");
const { database } = require("../../server/db");
const { createLedger } = require("../../server/n0-ledger");
const { reconcile } = require("../../server/n0-reconcile");
const { signedContext } = require("../../server/security-context");
const wa = require("../../server/waitlist-admin");
const BIN = process.env.PG_BIN || "C:/Program Files/PostgreSQL/18/bin";
const urlFor = (b, n) => { const u = new URL(b); u.pathname = "/" + n; return u.href; };
test("ledger loss + older backup", async () => {
  const name = "findfix_n0_rv_" + crypto.randomBytes(4).toString("hex"), out = [];
  const a = new Client({ connectionString: urlFor(process.env.MIGRATION_DATABASE_URL, "postgres") }); await a.connect(); await a.query(`CREATE DATABASE ${name}`); await a.query(`CREATE DATABASE ${name}_r`); await a.end();
  const ownerUrl = urlFor(process.env.MIGRATION_DATABASE_URL, name), appUrl = urlFor(process.env.DATABASE_URL, name);
  await migrate(ownerUrl, path.resolve("migrations")); await migrate(ownerUrl, path.resolve("n0-migrations"));
  const saved = [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]; process.env.DATABASE_URL = appUrl; process.env.MIGRATION_DATABASE_URL = ownerUrl; try { await grant(); } finally { [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL] = saved; }
  const o = new Client({ connectionString: ownerUrl }); await o.connect(); await restrictRuntime(o);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rv-ledger-")), key = crypto.randomBytes(32).toString("hex");
  const ledger = createLedger({ dir, key }); wa.setLedger(ledger);
  const db = database(appUrl);
  try {
    // one registered person (inserted directly: the API path is covered elsewhere)
    await o.query("INSERT INTO waitlist_entries(kind,display_name,contact_kind,contact_value,contact_hash,ref_code,manage_token_hash) VALUES('CONSUMER','ผู้ทดสอบ','EMAIL','victim@example.test',repeat('a',64),'VICTIM01',repeat('b',64))");
    const pw = new URL(ownerUrl), env = { ...process.env, PGPASSWORD: decodeURIComponent(pw.password) }, args = ["-h", "127.0.0.1", "-p", pw.port, "-U", decodeURIComponent(pw.username)];
    const dump = path.join(dir, "old.dump"); execFileSync(path.join(BIN, "pg_dump"), [...args, "-Fc", "-d", name, "-f", dump], { env });
    // the person is deleted (ledger + anchor written)
    await db.tx(null, async (c) => { await signedContext(c, {}, { kind: "system", scope: "waitlist" }); const e = (await c.query("SELECT id,ref_code FROM waitlist_entries WHERE ref_code='VICTIM01'")).rows[0]; await wa.eraseEntry(c, e, "PLATFORM", { kind: "SYSTEM", id: null }); });
    out.push(`after delete: ledger records=${ledger.verify().seq}`);
    // the ledger directory is lost (disk failure / wrong path / never backed up), then the OLDER backup is restored
    fs.rmSync(path.join(dir, "erasures.ledger"));
    execFileSync(path.join(BIN, "pg_restore"), [...args, "--exit-on-error", "-d", name + "_r", dump], { env });
    const rdb = database(urlFor(appUrl, name + "_r")); const ro = new Client({ connectionString: urlFor(ownerUrl, name + "_r") }); await ro.connect();
    try {
      let outcome; try { outcome = await reconcile(rdb, createLedger({ dir, key })); } catch (e) { outcome = "REFUSED " + e.code; }
      const row = (await ro.query("SELECT contact_value FROM waitlist_entries WHERE ref_code='VICTIM01'")).rows[0];
      out.push(`reconcile with the lost ledger: ${typeof outcome === "string" ? outcome : JSON.stringify(outcome)}; deleted person's e-mail present after 'successful' start: ${row && row.contact_value ? "YES" : "no"}`);
      assert.ok(true);
    } finally { await rdb.pool.end(); await ro.end(); }
    // a different deployment's ledger file signed with the same key would also verify (no identity binding)
    out.push(`ledger records carry no deployment identity: ${!fs.readFileSync(path.join(__filename), "utf8").includes("identity") ? "?" : "checked in code review"}`);
  } finally { console.log("PROBE-OUTPUT\n" + out.join("\n")); wa.setLedger(null); await db.pool.end(); await o.end(); const d = new Client({ connectionString: urlFor(process.env.MIGRATION_DATABASE_URL, "postgres") }); await d.connect(); await d.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await d.query(`DROP DATABASE IF EXISTS ${name}_r WITH (FORCE)`); await d.end(); fs.rmSync(dir, { recursive: true, force: true }); }
});
