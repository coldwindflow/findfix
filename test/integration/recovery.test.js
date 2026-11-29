"use strict";
// M01-R1: signing-key rotation and verified backup/restore on a real PostgreSQL test database.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");
const { rotate, prepareEnvFile, inspectRotation } = require("../../scripts/rotate-context-key");
const { backup, verifyRestore } = require("../../scripts/backup");

test("signing-key rotation with bounded grace and verified backup without key material", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const original = process.env.CONTEXT_SIGNING_KEY;
  try {
    const owner = await h.register("rotation");
    const session = () => h.request("GET", "/api/session", undefined, owner);
    assert.equal((await session()).status, 200);

    await t.test("rotation keeps the previous key valid only during the grace period", async () => {
      const next = crypto.randomBytes(32).toString("hex");
      await assert.rejects(rotate({ ownerUrl: process.env.MIGRATION_DATABASE_URL, currentKey: next, newKey: original }), /does not match/);
      await assert.rejects(rotate({ ownerUrl: process.env.MIGRATION_DATABASE_URL, currentKey: original, newKey: next, graceMinutes: 0 }), /Grace period/);
      await rotate({ ownerUrl: process.env.MIGRATION_DATABASE_URL, currentKey: original, newKey: next, graceMinutes: 5 });
      assert.equal((await session()).status, 200, "process still signing with the previous key during grace");
      process.env.CONTEXT_SIGNING_KEY = next;
      assert.equal((await session()).status, 200, "restarted process signs with the new key");
      await admin.query("UPDATE authz.context_key SET previous_valid_until=now()-interval '1 second'");
      process.env.CONTEXT_SIGNING_KEY = original;
      assert.equal((await session()).status, 401, "previous key rejected after grace");
      process.env.CONTEXT_SIGNING_KEY = crypto.randomBytes(32).toString("hex");
      assert.equal((await session()).status, 401, "unknown key rejected");
      process.env.CONTEXT_SIGNING_KEY = next;
      assert.equal((await session()).status, 200);
      for (const sql of ["SELECT secret FROM authz.context_key", "SELECT authz.signature_valid('x','y')"])
        await assert.rejects(h.db.pool.query(sql), { code: "42501" });
      // Restore the suite's key so later test files keep working against this database.
      await admin.query("UPDATE authz.context_key SET secret=decode($1,'hex'), previous_secret=NULL, previous_valid_until=NULL WHERE singleton", [original]);
      process.env.CONTEXT_SIGNING_KEY = original;
      assert.equal((await session()).status, 200);
    });

    await t.test("env file is prepared atomically beside the original and never printed", async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ff-rotate-"));
      const file = path.join(dir, ".env");
      fs.writeFileSync(file, "NODE_ENV=test\nCONTEXT_SIGNING_KEY=" + "a".repeat(64) + "\nPORT=3210\n");
      const key = "b".repeat(64), tmp = prepareEnvFile(file, key);
      assert.throws(() => prepareEnvFile(file, original), { code: "EEXIST" });
      assert.match(fs.readFileSync(file, "utf8"), /a{64}/, "original untouched until rename");
      assert.equal(fs.readFileSync(tmp, "utf8"), "NODE_ENV=test\nCONTEXT_SIGNING_KEY=" + key + "\nPORT=3210\n");
      fs.rmSync(dir, { recursive: true, force: true });
    });

    await t.test("recovery identifies the authoritative file on either side of commit", async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ff-key-state-"));
      const file = path.join(dir, ".env"), url = process.env.MIGRATION_DATABASE_URL;
      const next = crypto.randomBytes(32).toString("hex");
      try {
        fs.writeFileSync(file, "CONTEXT_SIGNING_KEY=" + original + "\n", { mode: 0o600 });
        const staged = prepareEnvFile(file, next);
        assert.equal(await inspectRotation(url, file), "installed");
        assert.throws(() => prepareEnvFile(file, original), { code: "EEXIST" });
        await rotate({ ownerUrl: url, currentKey: original, newKey: next });
        assert.equal(await inspectRotation(url, file), "staged");
        fs.renameSync(staged, file);
        await admin.query("UPDATE authz.context_key SET previous_valid_until=now()-interval '1 second'");
        process.env.CONTEXT_SIGNING_KEY = fs.readFileSync(file, "utf8").trim().split("=")[1];
        assert.equal((await session()).status, 200);
      } finally {
        await admin.query("UPDATE authz.context_key SET secret=decode($1,'hex'),previous_secret=NULL,previous_valid_until=NULL WHERE singleton", [original]);
        process.env.CONTEXT_SIGNING_KEY = original;
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    await t.test("verified backup excludes the signing key, preserves definer ownership and restores identical data", async () => {
      const out = fs.mkdtempSync(path.join(os.tmpdir(), "ff-backup-"));
      try {
        const { file, manifest } = await backup({ ownerUrl: process.env.MIGRATION_DATABASE_URL, appUrl: process.env.DATABASE_URL, outDir: out });
        assert.ok(fs.existsSync(file) && fs.existsSync(file + ".json"));
        assert.equal(manifest.sha256, crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex"));
        assert.deepEqual(
          { ok: manifest.verification.ok, key: manifest.verification.signing_key_rows_in_backup, definers: manifest.verification.unsafe_definer_owners, mismatched: manifest.verification.mismatched_tables, runtime: manifest.verification.runtime_rows_without_context, readable: manifest.verification.runtime_can_read_signing_key },
          { ok: true, key: 0, definers: [], mismatched: [], runtime: 0, readable: false },
        );
        assert.ok(manifest.tables.tenants.rows >= 1 && manifest.tables.schema_migrations.rows >= 18);
        const forged = { ...manifest.tables, tenants: { rows: 999, hash: "x" } };
        await assert.rejects(verifyRestore({ ownerUrl: process.env.MIGRATION_DATABASE_URL, appUrl: process.env.DATABASE_URL, file, expected: forged }), /BACKUP_VERIFICATION_FAILED/);
        const leftovers = (await admin.query("SELECT count(*)::int n FROM pg_database WHERE datname LIKE 'findfix_test_%' AND datname<>current_database()")).rows[0].n;
        assert.equal(leftovers, 0, "disposable restore databases are dropped");
      } finally {
        fs.rmSync(out, { recursive: true, force: true });
      }
    });
  } finally {
    process.env.CONTEXT_SIGNING_KEY = original;
    await h.close();
    await admin.end();
  }
});
