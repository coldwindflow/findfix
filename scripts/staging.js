"use strict";
// FINDFIX-RC002: reproducible PRIVATE staging installation on this computer, synthetic data only.
//   A dedicated PostgreSQL cluster (127.0.0.1:55435, own owner/app roles and passwords) separate from every development cluster,
//   the application in NODE_ENV=staging (server/config.js: https origin, loopback listener, Secure cookies, noindex, proxy trust = loopback),
//   and a NEW remotely-managed Cloudflare Tunnel run from a token FILE with an explicit empty config, so the CWF tunnel's ~/.cloudflared is never read or changed.
// Secrets are generated here, written only to .env.staging and .local/staging (owner-only ACL), and never printed.
// Commands (run from the repository root):
//   node scripts/staging.js init --origin=https://staging.example.com --access-team=https://<team>.cloudflareaccess.com --access-aud=<64 hex>
//                                                                      create cluster, database and .env.staging (refuses to overwrite anything)
//   node scripts/staging.js pg-start | pg-stop                         start/stop the dedicated cluster
//   node --env-file=.env.staging scripts/staging.js migrate             apply migrations and runtime grants
//   node --env-file=.env.staging scripts/staging.js seed                synthetic UAT data (refuses a non-empty database)
//   node --env-file=.env.staging server/main.js                         start the application (npm run staging:start)
//   node --env-file=.env.staging scripts/staging.js backup              verified backup (restored into a disposable database and compared)
//   node --env-file=.env.staging scripts/staging.js restore --file=<dump> [--activate]   restore into a NEW findfix_staging_r* database
//   node --env-file=.env.staging scripts/staging.js status              cluster, database, application readiness
//   node scripts/staging.js tunnel                                      run the tunnel from .local/staging/tunnel-token
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync, spawn } = require("node:child_process");
const ROOT = path.resolve(__dirname, "..");
const DIR = path.join(ROOT, ".local", "staging");
const PGDATA = path.join(DIR, "pg");
const ENV = path.join(ROOT, ".env.staging");
const PG_BIN = process.env.PG_BIN || "C:\\Program Files\\PostgreSQL\\18\\bin";
const CLOUDFLARED = process.env.CLOUDFLARED || "C:\\Program Files (x86)\\cloudflared\\cloudflared.exe";
const PG_PORT = 55435, APP_PORT = 3400, DB = "findfix_staging";
const WIN = process.platform === "win32";
const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || "").slice(name.length + 3);
const flag = (name) => process.argv.includes(`--${name}`);
const hex = (n = 32) => crypto.randomBytes(n).toString("hex");
const exe = (name) => path.join(PG_BIN, WIN ? name + ".exe" : name);

function ownerOnly(p) {
  if (!WIN) return fs.chmodSync(p, fs.statSync(p).isDirectory() ? 0o700 : 0o600);
  const who = spawnSync(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true }).stdout.trim().split(",").at(-1).replace(/"/g, "");
  if (!/^S-1-5-[0-9-]+$/.test(who)) throw new Error("cannot determine the current user's SID");
  const inherit = fs.statSync(p).isDirectory() ? "(OI)(CI)" : "";
  const r = spawnSync("icacls", [p, "/inheritance:r", "/grant:r", `*${who}:${inherit}F`, `*S-1-5-18:${inherit}F`], { stdio: "ignore", windowsHide: true });
  if (r.status !== 0) throw new Error(`could not restrict ${p}`);
}
function run(file, args, opts = {}) {
  const r = spawnSync(file, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true, ...opts });
  if (r.status !== 0) throw new Error(`${path.basename(file)} failed: ${String(r.stderr || "").slice(0, 300)}`);
}
function pgCtl(action) {
  if (!fs.existsSync(PGDATA)) throw new Error("staging cluster not initialised (run init)");
  if (action === "status") return spawnSync(exe("pg_ctl"), ["-D", PGDATA, "status"], { stdio: "ignore", windowsHide: true }).status === 0;
  // stdio fully ignored: the postmaster outlives pg_ctl and would otherwise hold an inherited pipe open forever. Errors are in postgres.log.
  const r = spawnSync(exe("pg_ctl"), ["-D", PGDATA, "-l", path.join(DIR, "postgres.log"), "-w", "-t", "60", action === "start" ? "start" : "stop"], { stdio: "ignore", windowsHide: true });
  if (r.status !== 0) throw new Error(`pg_ctl ${action} failed (see .local/staging/postgres.log)`);
  return true;
}
async function init() {
  const origin = arg("origin");
  let u;
  try { u = new URL(origin); } catch { throw new Error("--origin=https://<hostname> is required (the Cloudflare Access protected staging hostname)"); }
  if (u.protocol !== "https:" || u.port || u.pathname !== "/" || u.search || origin !== u.origin) throw new Error("--origin must be https://<hostname> without port or path");
  const team = arg("access-team"), aud = arg("access-aud");
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(team) || !/^[a-f0-9]{64}$/.test(aud)) throw new Error("--access-team=https://<team>.cloudflareaccess.com and --access-aud=<Access application audience tag> are required (the app refuses requests without a valid Access token)");
  if (fs.existsSync(ENV) || fs.existsSync(PGDATA)) throw new Error(".env.staging or .local/staging/pg already exists; nothing was changed");
  fs.mkdirSync(DIR, { recursive: true });
  ownerOnly(DIR);
  const ownerPw = hex(), appPw = hex();
  const pwfile = path.join(DIR, "initdb-password");
  fs.writeFileSync(pwfile, ownerPw, { mode: 0o600 });
  try {
    run(exe("initdb"), ["-D", PGDATA, "-U", "findfix_owner", `--pwfile=${pwfile}`, "--auth=scram-sha-256", "--encoding=UTF8", "--locale=C"]);
  } finally { fs.rmSync(pwfile, { force: true }); }
  fs.appendFileSync(path.join(PGDATA, "postgresql.conf"), `\nlisten_addresses = '127.0.0.1'\nport = ${PG_PORT}\n`);
  ownerOnly(PGDATA);
  pgCtl("start");
  const { Client } = require("pg");
  const admin = new Client({ host: "127.0.0.1", port: PG_PORT, user: "findfix_owner", password: ownerPw, database: "postgres" });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${DB}`);
  await admin.end();
  const env = [
    "# FindFix PRIVATE STAGING (synthetic data only). Generated by scripts/staging.js init. Never commit, never copy to another environment.",
    "NODE_ENV=staging", "HOST=127.0.0.1", `PORT=${APP_PORT}`, `APP_ORIGIN=${origin}`,
    "FINDFIX_STAGING_SYNTHETIC_ONLY=true", "STAGING_TRUSTED_PROXY=loopback", `CF_ACCESS_TEAM_DOMAIN=${team}`, `CF_ACCESS_AUD=${aud}`,
    `DATABASE_URL=postgresql://findfix_app:${appPw}@127.0.0.1:${PG_PORT}/${DB}`,
    `MIGRATION_DATABASE_URL=postgresql://findfix_owner:${ownerPw}@127.0.0.1:${PG_PORT}/${DB}`,
    `CONTEXT_SIGNING_KEY=${hex()}`, `TRACKING_LINK_KEY=${hex()}`, "",
  ].join("\n");
  fs.writeFileSync(ENV, env, { mode: 0o600 });
  ownerOnly(ENV);
  console.log(`staging initialised: cluster 127.0.0.1:${PG_PORT}, database ${DB}, .env.staging written (owner-only; values not shown)`);
}
function requireStagingEnv() {
  const { config } = require("../server/config");
  const s = config();
  if (s.mode !== "staging") throw new Error("run with --env-file=.env.staging");
  return s;
}
// Tooling (seed, backup verification) runs the development configuration against the staging database on loopback: same database, http loopback listener.
const toolEnv = (extra) => { const e = { ...process.env, NODE_ENV: "development", ...extra }; delete e.APP_ORIGIN; delete e.PORT; return e; };
function child(script, args, env) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd: ROOT, env, stdio: "inherit", windowsHide: true });
  if (r.status !== 0) throw new Error(`${path.basename(script)} failed`);
}
async function main() {
  const cmd = process.argv[2];
  if (cmd === "init") return init();
  if (cmd === "pg-start") { pgCtl("start"); return console.log("staging cluster started"); }
  if (cmd === "pg-stop") { pgCtl("stop"); return console.log("staging cluster stopped"); }
  if (cmd === "tunnel") {
    const token = path.join(DIR, "tunnel-token");
    if (!fs.existsSync(token)) throw new Error("save the tunnel token from the Cloudflare dashboard to .local/staging/tunnel-token first (owner-only)");
    ownerOnly(token);
    const cfg = path.join(DIR, "cloudflared.yml"); // explicit, empty: ~/.cloudflared (CWF) is never loaded
    if (!fs.existsSync(cfg)) fs.writeFileSync(cfg, "no-autoupdate: true\n");
    const p = spawn(CLOUDFLARED, ["--config", cfg, "tunnel", "--no-autoupdate", "run", "--token-file", token], { stdio: "inherit", windowsHide: true });
    return new Promise((r) => p.on("exit", r));
  }
  const s = requireStagingEnv();
  if (cmd === "migrate") {
    await require("./migrate").migrate();
    await require("./grant-app").grant();
    return console.log("staging migrations and grants applied");
  }
  if (cmd === "seed") {
    child(path.join(__dirname, "uat-seed.js"), [], toolEnv({ UAT_DB_NAME: DB, UAT_SEED_PORT: "3405" }));
    // The UAT fixture opens the network/directory owner switches and the MARKETPLACE/JOB_EXCHANGE channels to build its synthetic records.
    // Staging keeps every gated service CLOSED: re-closing them here is part of the installation, not an option. Opening one needs Founder approval.
    const { Client } = require("pg");
    const c = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await c.connect();
    await c.query("BEGIN");
    await c.query("UPDATE platform_settings SET value='false'::jsonb WHERE key IN ('network_active','public_directory_active','waitlist_collection_active','founding_applications_open','real_billing_enabled','review_text_public_active','rewards_approved','kyc_process_approved','synthetic_verification_allowed','cdp_projection_active')");
    await c.query("UPDATE tenant_channels SET active=false WHERE channel IN ('MARKETPLACE','JOB_EXCHANGE')");
    await c.query("COMMIT");
    await c.end();
    return console.log("synthetic data seeded; all gated platform switches and Marketplace/Job Exchange channels are closed");
  }
  if (cmd === "backup") return child(path.join(__dirname, "backup.js"), [`--out=${path.join(DIR, "backups")}`, "--keep=14", ...(arg("copy-to") ? [`--copy-to=${arg("copy-to")}`] : [])], toolEnv({}));
  if (cmd === "restore") {
    const file = path.resolve(arg("file"));
    if (!arg("file") || !fs.existsSync(file) || !fs.existsSync(file + ".json")) throw new Error("--file=<dump with its .json manifest> is required");
    const manifest = JSON.parse(fs.readFileSync(file + ".json", "utf8"));
    if (crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") !== manifest.sha256) throw new Error("dump does not match its manifest SHA-256");
    const target = `findfix_staging_r${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "")}`;
    const owner = new URL(process.env.MIGRATION_DATABASE_URL), app = new URL(process.env.DATABASE_URL);
    const { Client } = require("pg");
    const admin = new Client({ connectionString: owner.href });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${target}`);
    await admin.end();
    owner.pathname = app.pathname = "/" + target;
    run(exe("pg_restore"), ["--exit-on-error", "-d", target, file], { env: { ...process.env, PGHOST: owner.hostname, PGPORT: owner.port, PGUSER: decodeURIComponent(owner.username), PGPASSWORD: decodeURIComponent(owner.password) } });
    process.env.MIGRATION_DATABASE_URL = owner.href; process.env.DATABASE_URL = app.href;
    await require("./grant-app").grant(); // runtime grants and signing key from the environment, never from the backup
    if (flag("activate")) {
      const text = fs.readFileSync(ENV, "utf8").replace(/(DATABASE_URL=postgresql:\/\/[^\n]*\/)findfix_staging[a-z0-9_]*/g, `$1${target}`);
      fs.writeFileSync(ENV, text);
      ownerOnly(ENV);
    }
    return console.log(`restored into ${target}${flag("activate") ? "; .env.staging now points at it (restart the application)" : "; add --activate to switch .env.staging, then restart"}`);
  }
  if (cmd === "status") {
    const { Client } = require("pg");
    const c = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await c.connect();
    const r = (await c.query("SELECT current_database() db,(SELECT count(*)::int FROM schema_migrations) migrations,(SELECT count(*)::int FROM tenants) tenants")).rows[0];
    await c.end();
    // node:http, not fetch: fetch drops a custom Host header, and the application (correctly) refuses any Host but the staging hostname.
    const ready = await new Promise((resolve) => {
      const q = require("node:http").get({ host: "127.0.0.1", port: s.port, path: "/api/ready", headers: { Host: new URL(s.origin).host } }, (res) => { res.resume(); resolve(res.statusCode); });
      q.on("error", () => resolve("not running"));
    });
    return console.log(JSON.stringify({ cluster: `127.0.0.1:${PG_PORT}`, ...r, app_ready: ready, origin: s.origin }));
  }
  throw new Error("unknown command; see the header of scripts/staging.js");
}
main().catch((e) => { console.error(e.message); process.exit(1); });
