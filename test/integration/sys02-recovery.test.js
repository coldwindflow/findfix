"use strict";
// SYS-02 deployment recovery rehearsal (HQ): the pre-deployment backup is taken with the production backup code (scripts/backup.js:
// pg_dump + verified restore into a separate disposable database), then 063/064 run and new SYS-02 data is written. The rollback file
// refuses to delete that data; recovery restores the pre-deployment dump into a SEPARATE database whose content equals the backup
// fingerprint exactly (no SYS-02 schema, no post-deployment rows).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { Client } = require("pg");
const { migrate } = require("../../scripts/migrate");
const { backup, fingerprint } = require("../../scripts/backup");
const exec = promisify(execFile);
const pgBin = process.env.PG_BIN || (process.platform === "win32" ? "C:\\Program Files\\PostgreSQL\\18\\bin" : "");
const exe = (n) => (pgBin ? path.join(pgBin, n + (process.platform === "win32" ? ".exe" : "")) : n);

test("recovery from the pre-deployment backup restores the exact pre-SYS-02 state in a separate database", async () => {
  const owner = new URL(process.env.MIGRATION_DATABASE_URL), app = new URL(process.env.DATABASE_URL);
  const source = `findfix_test_${crypto.randomBytes(8).toString("hex")}`, restored = `findfix_test_${crypto.randomBytes(8).toString("hex")}`;
  const admin = new Client({ connectionString: owner.href });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${source}"`);
  const live = path.resolve("migrations");
  const upTo062 = fs.mkdtempSync(path.join(os.tmpdir(), "ff-rec-"));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "ff-bak-"));
  for (const f of fs.readdirSync(live).filter((n) => n.endsWith(".sql") && n < "063")) fs.copyFileSync(path.join(live, f), path.join(upTo062, f));
  const srcOwner = new URL(owner.href), srcApp = new URL(app.href);
  srcOwner.pathname = srcApp.pathname = "/" + source;
  const db = new Client({ connectionString: srcOwner.href });
  try {
    await migrate(srcOwner.href, upTo062);
    await db.connect();
    const t = (await db.query("INSERT INTO tenants(name,slug) VALUES('Live shop','live-shop') RETURNING id")).rows[0].id;
    await db.query("INSERT INTO service_regions(tenant_id,code,priority,south,north,west,east,active) VALUES($1,'EAST',1,13.6,13.9,100.6,100.9,true)", [t]);
    await db.query("INSERT INTO finance_settings(tenant_id,legal_name,address,phone) VALUES($1,'Live Co.','1 Road','000-000-0001')", [t]);
    // 1. Pre-deployment backup with the production code path (writers stopped: the fingerprint must not change during the dump).
    const { file, manifest } = await backup({ ownerUrl: srcOwner.href, appUrl: srcApp.href, outDir });
    assert.equal(manifest.verification.ok, true, "the backup was restored into a separate database and verified");
    assert.equal(manifest.verification.restored_database, "disposable");
    // 2. Deployment: 063/064, then new data written after the release.
    await migrate(srcOwner.href, live);
    await db.query("INSERT INTO service_regions(tenant_id,code,priority,area_code,label) VALUES($1,'D1001',2,'1001','พระนคร')", [t]);
    await db.query("UPDATE finance_settings SET email='live@example.test',address_line='1 Road',province_code='10',district_code='1001' WHERE tenant_id=$1", [t]);
    // 3. The down file is not a recovery path: it refuses while that data exists.
    await assert.rejects(db.query(fs.readFileSync(path.join(live, "rollback", "064_business_settings.down.sql"), "utf8")), /ROLLBACK_WOULD_DELETE_DATA/);
    // 4. Recovery: restore the pre-deployment dump into a separate database and compare with the backup fingerprint.
    await admin.query(`CREATE DATABASE "${restored}"`);
    const resOwner = new URL(owner.href);
    resOwner.pathname = "/" + restored;
    await exec(exe("pg_restore"), ["--exit-on-error", "-d", restored, file], { env: { ...process.env, PGHOST: owner.hostname, PGPORT: owner.port || "5432", PGUSER: decodeURIComponent(owner.username), PGPASSWORD: decodeURIComponent(owner.password) } });
    const after = await fingerprint(resOwner.href);
    assert.deepEqual(after, manifest.tables, "restored content equals the pre-deployment backup exactly");
    const r = new Client({ connectionString: resOwner.href });
    await r.connect();
    assert.equal((await r.query("SELECT to_regclass('geo_areas') AS t")).rows[0].t, null, "no SYS-02 schema after recovery");
    assert.equal((await r.query("SELECT count(*)::int n FROM schema_migrations WHERE name>='063'")).rows[0].n, 0);
    assert.deepEqual((await r.query("SELECT code FROM service_regions ORDER BY code")).rows.map((x) => x.code), ["EAST"]);
    await r.end();
    // The live (source) database is untouched by the rehearsal: SYS-02 data still there for incident analysis.
    assert.equal((await db.query("SELECT count(*)::int n FROM service_regions WHERE area_code IS NOT NULL")).rows[0].n, 1);
  } finally {
    await db.end().catch(() => {});
    for (const n of [source, restored]) await admin.query(`DROP DATABASE IF EXISTS "${n}" WITH (FORCE)`);
    await admin.end();
    for (const d of [upTo062, outDir]) fs.rmSync(d, { recursive: true, force: true });
  }
});
