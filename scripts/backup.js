"use strict";
// Verified local backup: pg_dump (custom format) without signing-key material, then a restore
// into a disposable findfix_test_* database that is re-keyed from the environment and checked.
// Usage: node --env-file=.env scripts/backup.js [--out=.local/backups]
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { Client } = require("pg");
const { config } = require("../server/config");
const exec = promisify(execFile);
const pgBin = process.env.PG_BIN || (process.platform === "win32" ? "C:\\Program Files\\PostgreSQL\\18\\bin" : "");
const exe = (name) => (pgBin ? path.join(pgBin, name + (process.platform === "win32" ? ".exe" : "")) : name);

function pgEnv(url) {
  return {
    ...process.env,
    PGHOST: url.hostname,
    PGPORT: url.port || "5432",
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
  };
}
// Row count and content hash per public table plus applied migrations.
async function fingerprint(connectionString) {
  const db = new Client({ connectionString });
  await db.connect();
  try {
    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const tables = (await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY 1")).rows.map((r) => r.tablename);
    const out = {};
    for (const t of tables)
      out[t] = (await db.query(`SELECT count(*)::int AS rows, md5(coalesce(string_agg(x::text,'|' ORDER BY x::text),'')) AS hash FROM public."${t}" x`)).rows[0];
    await db.query("COMMIT");
    return out;
  } finally {
    await db.end();
  }
}
async function backup({ ownerUrl, appUrl, outDir }) {
  const owner = new URL(ownerUrl);
  const name = owner.pathname.slice(1);
  if (owner.hostname !== "127.0.0.1" || !/^findfix_[a-z0-9_]+$/.test(name)) throw new Error("Only loopback findfix_* databases may be backed up by this script");
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(outDir, `${name}-${stamp}.dump`);
  const before = await fingerprint(owner.href);
  // The HMAC signing key is a secret: its table structure is kept, its data is excluded.
  await exec(exe("pg_dump"), ["-Fc", "--exclude-table-data=authz.context_key", "-d", name, "-f", file], { env: pgEnv(owner) });
  const after = await fingerprint(owner.href);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    fs.rmSync(file, { force: true });
    throw new Error("SOURCE_CHANGED_DURING_BACKUP: stop writers and retry");
  }
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const verification = await verifyRestore({ ownerUrl: owner.href, appUrl, file, expected: before });
  const manifest = { database: name, file: path.basename(file), created_at: new Date().toISOString(), sha256, bytes: fs.statSync(file).size, tables: before, verification };
  fs.writeFileSync(file + ".json", JSON.stringify(manifest, null, 2));
  return { file, manifest };
}
// Restores a dump into a fresh findfix_test_* database, re-keys it and checks integrity/isolation.
async function verifyRestore({ ownerUrl, appUrl, file, expected }) {
  const owner = new URL(ownerUrl), app = new URL(appUrl);
  const target = "findfix_test_" + crypto.randomBytes(8).toString("hex");
  const admin = new Client({ connectionString: owner.href });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${target}"`);
  const saved = { DATABASE_URL: process.env.DATABASE_URL, MIGRATION_DATABASE_URL: process.env.MIGRATION_DATABASE_URL };
  try {
    owner.pathname = app.pathname = "/" + target;
    await exec(exe("pg_restore"), ["--exit-on-error", "-d", target, file], { env: pgEnv(owner) });
    const restored = new Client({ connectionString: owner.href });
    await restored.connect();
    const keyRowsInBackup = (await restored.query("SELECT count(*)::int n FROM authz.context_key")).rows[0].n;
    // Ownership must survive restore: SECURITY DEFINER helpers may never run as a superuser or BYPASSRLS role.
    const unsafeDefiners = (await restored.query("SELECT p.proname FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE p.prosecdef AND p.pronamespace IN ('public'::regnamespace,'authz'::regnamespace) AND (r.rolsuper OR r.rolbypassrls)")).rows.map((r) => r.proname);
    await restored.end();
    // Re-provision runtime grants and the signing key from the environment (never from the backup).
    process.env.DATABASE_URL = app.href;
    process.env.MIGRATION_DATABASE_URL = owner.href;
    await require("./grant-app").grant();
    const actual = await fingerprint(owner.href);
    const mismatched = Object.keys(expected).filter((t) => JSON.stringify(expected[t]) !== JSON.stringify(actual[t]));
    const runtime = new Client({ connectionString: app.href });
    await runtime.connect();
    let unscopedRows = 0;
    for (const t of ["jobs", "customers", "sites", "allocations", "scheduling_policies"])
      if (actual[t]) unscopedRows += (await runtime.query(`SELECT count(*)::int n FROM public."${t}"`)).rows[0].n;
    let keyReadable = true;
    try {
      await runtime.query("SELECT 1 FROM authz.context_key");
    } catch {
      keyReadable = false;
    }
    await runtime.end();
    const result = { restored_database: "disposable", unsafe_definer_owners: unsafeDefiners, tables: Object.keys(actual).length, mismatched_tables: mismatched, signing_key_rows_in_backup: keyRowsInBackup, runtime_rows_without_context: unscopedRows, runtime_can_read_signing_key: keyReadable };
    result.ok = !unsafeDefiners.length && !mismatched.length && keyRowsInBackup === 0 && unscopedRows === 0 && !keyReadable;
    if (!result.ok) throw Object.assign(new Error("BACKUP_VERIFICATION_FAILED " + JSON.stringify(result)), { result });
    return result;
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    if (/^findfix_test_[0-9a-f]{16}$/.test(target)) await admin.query(`DROP DATABASE "${target}" WITH (FORCE)`);
    await admin.end();
  }
}
if (require.main === module)
  (async () => {
    config();
    const out = (process.argv.find((a) => a.startsWith("--out=")) || "--out=.local/backups").slice(6);
    const { file, manifest } = await backup({ ownerUrl: process.env.MIGRATION_DATABASE_URL, appUrl: process.env.DATABASE_URL, outDir: path.resolve(out) });
    // Retention: keep the newest N verified backups of this database (default: keep all). Only this script's own *.dump/.json files are ever removed.
    const keep = Number((process.argv.find((a) => a.startsWith("--keep=")) || "").slice(7));
    let pruned = 0;
    if (Number.isInteger(keep) && keep >= 1) {
      const dumps = fs.readdirSync(path.resolve(out)).filter((n) => n.startsWith(manifest.database + "-") && n.endsWith(".dump")).sort().reverse();
      for (const old of dumps.slice(keep)) { fs.rmSync(path.join(path.resolve(out), old), { force: true }); fs.rmSync(path.join(path.resolve(out), old + ".json"), { force: true }); pruned++; }
    }
    // Second copy: --copy-to=<directory> copies the dump and manifest and re-verifies the SHA-256 at the destination. A directory on the same disk is NOT off-host; the report says what was actually proven.
    let copy = null;
    const dest = (process.argv.find((a) => a.startsWith("--copy-to=")) || "").slice(10);
    if (dest) {
      fs.mkdirSync(path.resolve(dest), { recursive: true });
      for (const f of [file, file + ".json"]) fs.copyFileSync(f, path.join(path.resolve(dest), path.basename(f)));
      const sum = require("node:crypto").createHash("sha256").update(fs.readFileSync(path.join(path.resolve(dest), path.basename(file)))).digest("hex");
      if (sum !== manifest.sha256) throw new Error("COPY_VERIFICATION_FAILED");
      copy = { directory: path.resolve(dest), sha256_verified: true, off_host: false, note: "Verified byte-identical. Treated as OFF-HOST only if this directory is on another machine or storage account; restoring from it is a separate drill." };
    }
    console.log(JSON.stringify({ file, sha256: manifest.sha256, tables: Object.keys(manifest.tables).length, verification: manifest.verification, pruned_old_backups: pruned, second_copy: copy }, null, 2));
  })().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
module.exports = { backup, verifyRestore, fingerprint };
