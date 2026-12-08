"use strict";
// FINDFIX-N0-HARDENING-001: development-only. Creates a SEPARATE local PostgreSQL cluster for the N0 pre-registration database (own data directory, own port, own roles and passwords,
// own signing/ledger/tracking keys) and writes the ignored file .env.n0. It never touches the Core cluster. Refuses to run if the data directory already exists.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { Client } = require("pg");
const root = path.resolve(__dirname, "..");
const bin = process.env.PG_BIN || (process.platform === "win32" ? "C:/Program Files/PostgreSQL/18/bin" : "");
const exe = (n) => (bin ? path.join(bin, n + (process.platform === "win32" ? ".exe" : "")) : n);
const hex = (n) => crypto.randomBytes(n).toString("hex");
const lk = require("../server/n0-ledger").generateKeyPair(); // Ed25519 ledger key pair (local cluster only)
const PORT = Number(process.env.N0_PG_PORT || 55433), DB = "findfix_n0";
const data = path.join(root, ".local/pg-n0"), envFile = path.join(root, ".env.n0");
const verifierFile = path.join(root, ".env.n0-verifier");
(async () => {
  if (fs.existsSync(data) || fs.existsSync(envFile) || fs.existsSync(verifierFile)) throw new Error("N0 cluster or .env.n0 already exists; this script never replaces data");
  const ownerPw = hex(24), appPw = hex(24), pwfile = path.join(root, ".local/n0-initdb-pw");
  fs.mkdirSync(path.join(root, ".local"), { recursive: true });
  fs.writeFileSync(pwfile, ownerPw);
  try { execFileSync(exe("initdb"), ["-D", data, "-U", "findfix_owner", `--pwfile=${pwfile}`, "--auth=scram-sha-256", "--encoding=UTF8", "--locale=C"], { stdio: "pipe" }); } finally { fs.rmSync(pwfile, { force: true }); }
  fs.appendFileSync(path.join(data, "postgresql.conf"), `\nlisten_addresses = '127.0.0.1'\nport = ${PORT}\n`);
  execFileSync(exe("pg_ctl"), ["-D", data, "-l", path.join(root, ".local/pg-n0.log"), "-w", "start"], { stdio: "ignore" });
  const admin = new Client({ connectionString: `postgresql://findfix_owner:${ownerPw}@127.0.0.1:${PORT}/postgres` });
  await admin.connect(); await admin.query(`CREATE DATABASE ${DB}`); await admin.end();
  const url = (u, p) => `postgresql://${u}:${p}@127.0.0.1:${PORT}/${DB}`;
  const identity = crypto.randomUUID(), verifierUrl = url("findfix_n0_verifier", hex(24));
  const ledgerDir = path.join(root, ".local/n0-ledger"), checkpointDir = path.join(root, ".local/n0-checkpoint");
  const env = [
    "NODE_ENV=development", "N0_PUBLIC_ORIGIN=http://127.0.0.1:3300", "N0_LISTEN_PORT=3300",
    `DATABASE_URL=${url("findfix_app", appPw)}`, `N0_OWNER_DATABASE_URL=${url("findfix_owner", ownerPw)}`, `N0_DATABASE_NAME=${DB}`, `N0_IDENTITY_ID=${identity}`,
    `N0_ADMIN_DATABASE_URL=${url("findfix_n0_admin", hex(24))}`,
    `CONTEXT_SIGNING_KEY=${hex(32)}`, `TRACKING_LINK_KEY=${hex(32)}`, `N0_LEDGER_SIGNING_KEYS=LEDGER01=${lk.seed}`, `N0_LEDGER_VERIFY_KEYS=LEDGER01=${lk.pub}`, `N0_LEDGER_DIR=${ledgerDir}`,
    `N0_CHECKPOINT_DIR=${checkpointDir}`, // local only; production: a different volume/host, and N0_LEDGER_MIRROR_DIR on append-only storage
    "N0_VERIFIER_URL=http://127.0.0.1:3301/verify", "N0_OTP_DAILY_CAP=300", "",
  ].join("\n");
  fs.writeFileSync(envFile, env, { mode: 0o600 });
  fs.writeFileSync(verifierFile, ["NODE_ENV=test", "N0_VERIFIER_PORT=3301", `N0_VERIFIER_DATABASE_URL=${verifierUrl}`,
    `N0_DATABASE_NAME=${DB}`, `N0_IDENTITY_ID=${identity}`, `N0_LEDGER_DIR=${ledgerDir}`, `N0_CHECKPOINT_DIR=${checkpointDir}`,
    `N0_LEDGER_VERIFY_KEYS=LEDGER01=${lk.pub}`, ""].join("\n"), { mode: 0o600, flag: "wx" });
  console.log(`N0 cluster created on 127.0.0.1:${PORT} (database ${DB}); secrets are in .env.n0 (ignored). Next: node --env-file=.env.n0 --env-file=.env.n0-verifier scripts/n0-provision.js, then initialize the ledger and start the verifier and N0 processes separately`);
})().catch((e) => { console.error(e.message); process.exit(1); });
