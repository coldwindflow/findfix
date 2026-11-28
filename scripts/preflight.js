"use strict";
// M05 Phase I: migration and environment preflight. Read-only: it never changes the database. Run before every start/migrate/restore.
// Checks: environment validation, runtime role restrictions, applied vs pending migrations and checksums, rollback script coverage, append-only/hardening grants,
// signing-key presence (never printed) and that pg_dump/pg_restore are available for backups.
// Usage: node --env-file=.env scripts/preflight.js [--json]      Exit code 1 when any check fails.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { Client } = require("pg");
const { config } = require("../server/config");
const exec = promisify(execFile);

async function preflight(env = process.env, dir = path.join(__dirname, "../migrations")) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ check: name, status: ok ? "PASS" : "FAIL", detail });
  let settings;
  try { settings = config(env); add("environment", true, `loopback ${settings.origin}`); } catch (e) { add("environment", false, e.message); return checks; }
  const files = fs.readdirSync(dir).filter((n) => n.endsWith(".sql")).sort();
  const owner = new Client({ connectionString: env.MIGRATION_DATABASE_URL });
  const app = new Client({ connectionString: env.DATABASE_URL });
  try {
    await owner.connect();
    add("owner connection", true);
  } catch (e) { add("owner connection", false, e.code || e.message); return checks; }
  try {
    const applied = new Map((await owner.query("SELECT name,checksum FROM schema_migrations")).rows.map((r) => [r.name, r.checksum]));
    const pending = [], mismatch = [];
    for (const f of files) {
      const sum = crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, f), "utf8").replace(/\r\n/g, "\n")).digest("hex");
      if (!applied.has(f)) pending.push(f); else if (applied.get(f) !== sum) mismatch.push(f);
    }
    const missing = [...applied.keys()].filter((n) => !files.includes(n));
    add("migrations applied", !pending.length, pending.length ? `pending: ${pending.join(", ")}` : `${files.length} applied`);
    add("migration checksums", !mismatch.length && !missing.length, mismatch.length || missing.length ? `changed: ${mismatch.join(", ")} missing files: ${missing.join(", ")}` : "unchanged since applied");
    const noRollback = files.filter((f) => Number(f.slice(0, 3)) >= 20).filter((f) => !fs.existsSync(path.join(dir, "rollback", f.replace(/\.sql$/, ".down.sql"))));
    add("rollback scripts", !noRollback.length, noRollback.length ? `missing: ${noRollback.join(", ")}` : "every migration from 020 has one");
    const key = (await owner.query("SELECT count(*)::int n FROM authz.context_key")).rows[0].n;
    add("signing key present", key === 1, key === 1 ? "present (not printed)" : `rows: ${key}`);
    const priv = async (table, p) => (await owner.query("SELECT has_table_privilege('findfix_app',$1,$2) AS ok", [`public.${table}`, p])).rows[0].ok;
    const append = ["audit_log", "worker_runs", "webhook_events", "notification_attempts", "payments", "stock_movements"].filter((t) => files.length);
    const weak = [];
    for (const t of append) { try { if ((await priv(t, "UPDATE")) || (await priv(t, "DELETE"))) weak.push(t); } catch { /* table absent on an older schema */ } }
    add("append-only grants", !weak.length, weak.length ? `app role can modify: ${weak.join(", ")} (run grant-app)` : "evidence tables are not modifiable by the app role");
    add("schema_migrations hidden from app", !(await priv("schema_migrations", "SELECT")), "");
  } catch (e) { add("migration state", false, e.code || e.message); }
  finally { await owner.end(); }
  try {
    await app.connect();
    const r = (await app.query("SELECT rolname,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0];
    add("runtime role restricted", r.rolname === "findfix_app" && !r.rolsuper && !r.rolbypassrls, `${r.rolname} super=${r.rolsuper} bypassrls=${r.rolbypassrls}`);
    await app.end();
  } catch (e) { add("runtime role restricted", false, e.code || e.message); }
  const pgBin = env.PG_BIN || (process.platform === "win32" ? "C:\\Program Files\\PostgreSQL\\18\\bin" : "");
  for (const tool of ["pg_dump", "pg_restore"]) {
    try { await exec(pgBin ? path.join(pgBin, tool + (process.platform === "win32" ? ".exe" : "")) : tool, ["--version"]); add(tool, true); } catch { add(tool, false, "not found: backups cannot run"); }
  }
  return checks;
}
if (require.main === module) {
  preflight().then((checks) => {
    const failed = checks.filter((c) => c.status === "FAIL");
    if (process.argv.includes("--json")) console.log(JSON.stringify({ ok: !failed.length, checks }, null, 2));
    else for (const c of checks) console.log(`${c.status} ${c.check}${c.detail ? " - " + c.detail : ""}`);
    process.exitCode = failed.length ? 1 : 0;
  });
}
module.exports = { preflight };
