"use strict";
// SYS-03: administration of pre-registrations on the dedicated N0 database: filtered pseudonymous list, status workflow toward an invitation (n0_005: status is the only
// column the administration role may change), filtered CSV/JSON export to an owner-only file, and the unchanged limits of the role.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Client } = require("pg");
const { createOperator } = require("../../scripts/n0-provision");
const { run: adminRun } = require("../../scripts/n0-admin");
const { makeN0Db, dropDb, hex, ledgerSetup, initLedger } = require("./n0-support");

async function seed(c, ref, kind, name, province, trade, source, status = "NEW") {
  await c.query(`INSERT INTO waitlist_entries(kind,display_name,contact_kind,contact_value,contact_hash,province,trade,source,ref_code,status)
    VALUES($1,$2,'EMAIL',$3,$4,$5,$6,$7,$8,$9)`, [kind, name, ref.toLowerCase() + "@example.test", hex(), province, trade, source, ref, status]);
}
test("N0 administration: filtered list, status workflow, filtered export; the role still cannot edit anything else", async () => {
  const n0 = await makeN0Db(), ls = ledgerSetup(n0, { mirror: true });
  await initLedger(n0, ls);
  const owner = new Client({ connectionString: n0.ownerUrl }); await owner.connect();
  const admin = new Client({ connectionString: n0.adminUrl }); await admin.connect();
  try {
    await seed(owner, "LISTA001", "TECHNICIAN", "ช่าง หนึ่ง", "กรุงเทพมหานคร", "aircon", { utm_source: "line" });
    await seed(owner, "LISTA002", "BUSINESS", "ร้าน สอง", "เชียงใหม่", "electrical", { utm_source: "facebook" });
    await seed(owner, "LISTA003", "CONSUMER", "=HYPERLINK(\"x\")", "กรุงเทพมหานคร", "aircon", { utm_source: "line" });
    await owner.query("UPDATE waitlist_entries SET created_at='2026-01-01T00:00:00Z' WHERE ref_code='LISTA002'");
    const admToken = await createOperator({ N0_OWNER_DATABASE_URL: n0.ownerUrl }, "prereg-admin", "ADMIN");
    const viewToken = await createOperator({ N0_OWNER_DATABASE_URL: n0.ownerUrl }, "prereg-viewer", "VIEWER");
    const env = (token) => ({ ...ls.env, N0_ADMIN_DATABASE_URL: n0.adminUrl, N0_DATABASE_NAME: n0.name, N0_ADMIN_TOKEN: token, TRACKING_LINK_KEY: process.env.TRACKING_LINK_KEY });
    const cli = (token, ...args) => adminRun(args, env(token));
    const refs = (r) => r.rows.map((x) => x.ref_code).sort();

    // list: filters combine, values are validated, no name or contact is ever printed
    const all = await cli(admToken, "list");
    assert.equal(all.count, 3); assert.ok(!JSON.stringify(all).match(/example\.test|ช่าง หนึ่ง|HYPERLINK/));
    assert.deepEqual(refs(await cli(admToken, "list", "--province", "10", "--trade", "aircon")), ["LISTA001", "LISTA003"]);
    assert.deepEqual(refs(await cli(admToken, "list", "--province", "เชียงใหม่")), ["LISTA002"]);
    assert.deepEqual(refs(await cli(admToken, "list", "--kind", "CONSUMER", "--source", "line")), ["LISTA003"]);
    assert.deepEqual(refs(await cli(admToken, "list", "--since", "2026-06-01")), ["LISTA001", "LISTA003"]);
    assert.deepEqual(refs(await cli(admToken, "list", "--until", "2026-06-01")), ["LISTA002"]);
    assert.equal((await cli(admToken, "list", "--limit", "1")).count, 1);
    for (const bad of [["--province", "Atlantis"], ["--trade", "x;y"], ["--status", "DONE"], ["--since", "yesterday"], ["--ref", "bad"], ["--kind", "ADMIN"]])
      await assert.rejects(() => cli(admToken, "list", ...bad), (e) => /^INVALID_/.test(e.code || e.message || ""), bad.join(" "));
    // the viewer role never sees personal-data tables
    await assert.rejects(() => cli(viewToken, "list"), { code: "DENIED" });

    // status workflow toward an invitation: only ADMIN, one reference, audited in the entry's event history
    await assert.rejects(() => cli(viewToken, "set-status", "--ref", "LISTA001", "--status", "INVITED"), { code: "DENIED" });
    await assert.rejects(() => cli(admToken, "set-status", "--ref", "LISTA001", "--status", "DONE"), { code: "USAGE" });
    await assert.rejects(() => cli(admToken, "set-status", "--ref", "NOSUCH01", "--status", "INVITED"), { code: "NOT_FOUND" });
    assert.deepEqual(await cli(admToken, "set-status", "--ref", "LISTA001", "--status", "INVITED"), { ref_code: "LISTA001", status: "INVITED", previous: "NEW" });
    assert.deepEqual(refs(await cli(admToken, "list", "--status", "INVITED")), ["LISTA001"]);
    assert.equal((await owner.query("SELECT count(*)::int n FROM waitlist_events e JOIN waitlist_entries w ON w.id=e.entry_id WHERE w.ref_code='LISTA001' AND e.action='status_changed'")).rows[0].n, 1);
    await cli(admToken, "set-status", "--ref", "LISTA001", "--status", "INVITED"); // same value: no second event
    assert.equal((await owner.query("SELECT count(*)::int n FROM waitlist_events e JOIN waitlist_entries w ON w.id=e.entry_id WHERE w.ref_code='LISTA001' AND e.action='status_changed'")).rows[0].n, 1);

    // n0_005: the administration role may change the status column and nothing else, even with direct SQL inside an ADMIN session
    await admin.query("BEGIN"); await admin.query("SELECT n0_admin_login($1,'probe')", [admToken]);
    for (const sql of ["UPDATE waitlist_entries SET display_name='x' WHERE ref_code='LISTA002'", "UPDATE waitlist_entries SET contact_value='x@example.test' WHERE ref_code='LISTA002'",
      "UPDATE waitlist_entries SET province=NULL WHERE ref_code='LISTA002'", "UPDATE waitlist_entries SET ref_code='ZZZZZZZZ' WHERE ref_code='LISTA002'",
      "UPDATE waitlist_entries SET status='CLOSED',trade='other' WHERE ref_code='LISTA002'", "UPDATE waitlist_entries SET erased_at=now() WHERE ref_code='LISTA002'",
      "UPDATE waitlist_entries SET referred_by=(SELECT id FROM waitlist_entries WHERE ref_code='LISTA001') WHERE ref_code='LISTA002'"]) {
      await admin.query("SAVEPOINT s");
      await assert.rejects(() => admin.query(sql), (e) => e.code === "42501" || e.code === "23514", sql);
      await admin.query("ROLLBACK TO SAVEPOINT s");
    }
    await admin.query("ROLLBACK");
    // the viewer session cannot change the status even with direct SQL
    await admin.query("BEGIN"); await admin.query("SELECT n0_admin_login($1,'probe')", [viewToken]);
    assert.equal((await admin.query("UPDATE waitlist_entries SET status='CLOSED' WHERE ref_code='LISTA002'")).rowCount, 0);
    await admin.query("ROLLBACK");
    assert.equal((await owner.query("SELECT status FROM waitlist_entries WHERE ref_code='LISTA002'")).rows[0].status, "NEW");

    // export: owner-only file, same filters, csv neutralises spreadsheet formulas, the audit trail holds counts and filter names but no personal data
    const csvFile = path.join(ls.base, "export.csv"), jsonFile = path.join(ls.base, "export.json");
    const a = await cli(admToken, "export", "--out", csvFile, "--format", "csv", "--province", "10");
    assert.equal(a.exported, 2); assert.equal(a.format, "csv");
    const csv = fs.readFileSync(csvFile, "utf8");
    assert.match(csv.split("\n")[0], /^"?ref_code"?,kind,display_name,contact_kind,contact_value/);
    assert.ok(csv.includes("\"'=HYPERLINK(\"\"x\"\")\""), "a leading = is neutralised");
    assert.ok(csv.includes("lista001@example.test") && !csv.includes("lista002@example.test"));
    const b = await cli(admToken, "export", "--out", jsonFile, "--status", "INVITED");
    assert.equal(b.exported, 1); assert.equal(JSON.parse(fs.readFileSync(jsonFile, "utf8")).rows[0].display_name, "ช่าง หนึ่ง");
    await assert.rejects(() => cli(admToken, "export", "--out", path.join(ls.base, "x.bin"), "--format", "xml"), { code: "USAGE" });
    const trail = JSON.stringify((await owner.query("SELECT detail FROM n0_admin_audit WHERE action IN ('list','export','set-status')")).rows);
    assert.ok(!/@example\.test|ช่าง|HYPERLINK/.test(trail), "no personal data in the audit trail");
  } finally { await admin.end().catch(() => {}); await owner.end(); await dropDb(n0); }
});
