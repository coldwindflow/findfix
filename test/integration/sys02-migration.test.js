"use strict";
// SYS-02 migration safety: 063/064 applied to a database that already holds data from before SYS-02 (coordinate zones, a manual
// site override, branch territories, a document issuer profile) keep every existing row and value, keep the row-level security
// policies of the touched tables, resolve the old zones exactly as before, and roll back cleanly.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { migrate } = require("../../scripts/migrate");

test("migrations 063/064 keep existing data, policies and zone resolution; rollback restores the schema", async () => {
  const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL);
  const name = `findfix_test_${crypto.randomBytes(8).toString("hex")}`;
  const admin = new Client({ connectionString: ownerUrl.href });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  ownerUrl.pathname = "/" + name;
  const live = path.resolve("migrations");
  const before062 = fs.mkdtempSync(path.join(os.tmpdir(), "ff-mig-"));
  for (const f of fs.readdirSync(live).filter((n) => n.endsWith(".sql") && n < "063")) fs.copyFileSync(path.join(live, f), path.join(before062, f));
  const db = new Client({ connectionString: ownerUrl.href });
  try {
    await migrate(ownerUrl.href, before062);
    await db.connect();
    // Data as it exists before SYS-02 (inserted by the owner role, like a restored backup).
    const t = (await db.query("INSERT INTO tenants(name,slug) VALUES('Legacy shop','legacy-shop') RETURNING id")).rows[0].id;
    const c = (await db.query("INSERT INTO customers(tenant_id,name,phone) VALUES($1,'Legacy customer','000-000-0000') RETURNING id", [t])).rows[0].id;
    await db.query("INSERT INTO service_regions(tenant_id,code,priority,south,north,west,east,active) VALUES($1,'EAST',1,13.6,13.9,100.6,100.9,true),($1,'WEST',2,13.6,13.9,100.3,100.6,false)", [t]);
    const s1 = (await db.query("INSERT INTO sites(tenant_id,customer_id,name,address,latitude,longitude) VALUES($1,$2,'Coordinates','x',13.7,100.7) RETURNING id", [t, c])).rows[0].id;
    const s2 = (await db.query("INSERT INTO sites(tenant_id,customer_id,name,address,service_zone) VALUES($1,$2,'Override','x','WEST') RETURNING id", [t, c])).rows[0].id;
    const b = (await db.query("INSERT INTO branches(tenant_id,name,address) VALUES($1,'Branch','x') RETURNING id", [t])).rows[0].id;
    await db.query("INSERT INTO branch_regions(tenant_id,branch_id,region_code) VALUES($1,$2,'EAST')", [t, b]);
    await db.query("INSERT INTO finance_settings(tenant_id,legal_name,tax_id,address,phone) VALUES($1,'Legacy Co.','','1 Legacy road','000-000-0001')", [t]);
    const snapshot = async () => ({
      regions: (await db.query("SELECT code,priority,south,north,west,east,active,version FROM service_regions WHERE tenant_id=$1 ORDER BY code", [t])).rows,
      sites: (await db.query("SELECT id,name,address,latitude,longitude,service_zone,version FROM sites WHERE tenant_id=$1 ORDER BY name", [t])).rows,
      branches: (await db.query("SELECT region_code FROM branch_regions WHERE tenant_id=$1", [t])).rows,
      finance: (await db.query("SELECT legal_name,tax_id,branch_code,address,phone,vat_registered FROM finance_settings WHERE tenant_id=$1", [t])).rows,
    });
    const policies = async () => (await db.query("SELECT tablename,policyname,cmd,roles::text,qual,with_check FROM pg_policies WHERE tablename IN ('service_regions','sites','finance_settings','tenant_branding') ORDER BY 1,2")).rows;
    // The zone resolution used by dispatch, before (062) and after (064, with the district step added first).
    const zone062 = `SELECT COALESCE(s.service_zone,(SELECT r.code FROM service_regions r WHERE r.tenant_id=s.tenant_id AND r.active AND s.latitude BETWEEN r.south AND r.north AND s.longitude BETWEEN r.west AND r.east ORDER BY r.priority LIMIT 1)) AS z FROM sites s WHERE s.id=$1`;
    const jobsSrc = fs.readFileSync(path.resolve("server/jobs.js"), "utf8");
    const zone064 = jobsSrc.match(/`(SELECT COALESCE\(s\.service_zone,[\s\S]*?)`/)[1].replace("s.tenant_id=$1 AND s.id=$2 AND ($3::uuid IS NULL OR s.customer_id=$3)", "s.id=$1");
    const before = await snapshot(), policiesBefore = await policies();
    const zonesBefore = [(await db.query(zone062, [s1])).rows[0].z, (await db.query(zone062, [s2])).rows[0].z];
    assert.deepEqual(zonesBefore, ["EAST", "WEST"]);

    await migrate(ownerUrl.href, live);
    assert.deepEqual(await snapshot(), before, "every existing value is unchanged by 063/064");
    assert.deepEqual(await policies(), policiesBefore, "row-level security of the touched tables is unchanged");
    assert.deepEqual((await db.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE relname IN ('service_regions','sites','finance_settings') ORDER BY relname")).rows.map((r) => [r.relrowsecurity, r.relforcerowsecurity]), [[true, true], [true, true], [true, true]]);
    assert.deepEqual([(await db.query(zone064, [s1])).rows[0].service_zone, (await db.query(zone064, [s2])).rows[0].service_zone], zonesBefore, "old zones resolve exactly as before");
    const added = (await db.query("SELECT area_code,label,south IS NOT NULL AS envelope FROM service_regions WHERE tenant_id=$1 ORDER BY code", [t])).rows;
    assert.deepEqual(added.map((r) => [r.area_code, r.label, r.envelope]), [[null, "", true], [null, "", true]], "existing zones stay coordinate zones");
    assert.equal((await db.query("SELECT count(*)::int n FROM sites WHERE tenant_id=$1 AND area_code IS NOT NULL", [t])).rows[0].n, 0, "no district guessed for existing locations");
    // geo_areas is shared reference data with no tenant column: nothing tenant-specific can be read through it.
    assert.deepEqual((await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='geo_areas' AND column_name LIKE '%tenant%'")).rows, []);
    // Invalid states are refused by the database itself.
    await assert.rejects(db.query("INSERT INTO service_regions(tenant_id,code,priority,area_code,south,north,west,east) VALUES($1,'BAD',9,'1001',1,2,3,4)", [t]), /service_regions_area_or_envelope/);
    await assert.rejects(db.query("INSERT INTO service_regions(tenant_id,code,priority) VALUES($1,'EMPTY',8)", [t]), /service_regions_area_or_envelope/);
    await assert.rejects(db.query("UPDATE finance_settings SET province_code='10',district_code='1206' WHERE tenant_id=$1", [t]), /finance_settings_area_chain/);
    await assert.rejects(db.query("UPDATE sites SET area_code='9999' WHERE id=$1", [s1]), /foreign key/);

    // Rollback 064 then 063: area zones are removed (they cannot exist without 064), old data is intact.
    await db.query("INSERT INTO service_regions(tenant_id,code,priority,area_code,label) VALUES($1,'D1001',3,'1001','พระนคร')", [t]);
    const down064 = fs.readFileSync(path.join(live, "rollback", "064_business_settings.down.sql"), "utf8");
    await assert.rejects(db.query(down064), /ROLLBACK_WOULD_DELETE_DATA/, "the down file refuses while SYS-02 data exists");
    assert.equal((await db.query("SELECT count(*)::int n FROM service_regions WHERE area_code IS NOT NULL")).rows[0].n, 1, "nothing deleted by the refused rollback");
    await db.query("SET findfix.rollback_confirm_data_loss = 'yes'"); // explicit operator confirmation (test only)
    for (const n of ["064", "063"]) await db.query(fs.readFileSync(path.join(live, "rollback", fs.readdirSync(path.join(live, "rollback")).find((f) => f.startsWith(n))), "utf8"));
    assert.deepEqual(await snapshot(), before, "rollback keeps the pre-SYS-02 data");
    assert.deepEqual(await policies(), policiesBefore);
    assert.equal((await db.query("SELECT to_regclass('geo_areas') AS t")).rows[0].t, null);
    await migrate(ownerUrl.href, live);
    assert.deepEqual(await snapshot(), before, "re-applying is clean");
  } finally {
    await db.end().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.end();
    fs.rmSync(before062, { recursive: true, force: true });
  }
});
