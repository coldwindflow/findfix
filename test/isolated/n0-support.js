"use strict";
// Test support for the N0 suites. Disposable N0 databases are created on the DEDICATED N0 cluster (.env.n0), never on the shared Core cluster, because N0 provisioning
// manages a cluster-wide role (findfix_n0_admin). The databases are built exactly like provisioning does (core + N0 migrations, restricted runtime and admin roles, identity).
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const util = require("node:util");
const crypto = require("node:crypto");
const { Client, Pool } = require("pg");
const { once } = require("node:events");
const { migrate } = require("../../scripts/migrate");
const { grant } = require("../../scripts/grant-app");
const { restrictRuntime, restrictAdmin, verifierLogin, ledgerInit } = require("../../scripts/n0-provision");
const { generateKeyPair, createLedger } = require("../../server/n0-ledger");
const { createVerifier, verifierServer } = require("../../server/n0-verifier");

const hex = () => crypto.randomBytes(32).toString("hex");
const urlFor = (base, name) => { const u = new URL(base); u.pathname = "/" + name; return u.href; };
function n0ClusterEnv() {
  const f = path.resolve(process.env.N0_TEST_ENV_FILE || ".env.n0");
  if (!fs.existsSync(f)) throw new Error("the N0 suites need the dedicated local N0 cluster (.env.n0, npm run n0:cluster); they never fall back to the Core cluster");
  const e = util.parseEnv(fs.readFileSync(f, "utf8"));
  for (const k of ["N0_OWNER_DATABASE_URL", "DATABASE_URL", "N0_ADMIN_DATABASE_URL", "N0_VERIFIER_DATABASE_URL"]) if (!e[k]) throw new Error(`.env.n0 lacks ${k}`);
  return e;
}
async function makeN0Db() {
  const E = n0ClusterEnv();
  const name = "findfix_n0_t_" + crypto.randomBytes(5).toString("hex"), identity = crypto.randomUUID();
  const a = new Client({ connectionString: urlFor(E.N0_OWNER_DATABASE_URL, "postgres") }); await a.connect(); await a.query(`CREATE DATABASE ${name}`); await a.end();
  const ownerUrl = urlFor(E.N0_OWNER_DATABASE_URL, name), appUrl = urlFor(E.DATABASE_URL, name), adminUrl = urlFor(E.N0_ADMIN_DATABASE_URL, name), verifierUrl = urlFor(E.N0_VERIFIER_DATABASE_URL, name);
  await migrate(ownerUrl, path.resolve("migrations")); await migrate(ownerUrl, path.resolve("n0-migrations"));
  const saved = { a: process.env.DATABASE_URL, m: process.env.MIGRATION_DATABASE_URL };
  process.env.DATABASE_URL = appUrl; process.env.MIGRATION_DATABASE_URL = ownerUrl;
  try { await grant(); } finally { process.env.DATABASE_URL = saved.a; process.env.MIGRATION_DATABASE_URL = saved.m; }
  const o = new Client({ connectionString: ownerUrl }); await o.connect();
  try {
    await restrictRuntime(o); await restrictAdmin(o, name);
    const roles = (await o.query("SELECT rolname,rolcanlogin FROM pg_roles WHERE rolname IN ('findfix_n0_admin','findfix_n0_verifier')")).rows;
    if (!roles.find(role => role.rolname === "findfix_n0_admin")?.rolcanlogin) {
      const password = decodeURIComponent(new URL(adminUrl).password);
      await o.query("ALTER ROLE findfix_n0_admin LOGIN PASSWORD " + o.escapeLiteral(password));
    }
    const needsVerifierLogin = !roles.find(role => role.rolname === "findfix_n0_verifier")?.rolcanlogin;
    await verifierLogin(o, { N0_OWNER_DATABASE_URL: ownerUrl, DATABASE_URL: appUrl, N0_ADMIN_DATABASE_URL: adminUrl,
      N0_VERIFIER_DATABASE_URL: needsVerifierLogin ? verifierUrl : undefined }, name);
    // findfix_n0_admin is a cluster-wide role, provisioned once for the local cluster (npm run n0:provision): its attributes and password are never changed by a test.
    await o.query("INSERT INTO n0_identity(id,db_name) VALUES($1,$2)", [identity, name]);
  } finally { await o.end(); }
  return { name, ownerUrl, appUrl, adminUrl, verifierUrl, identity, cluster: E };
}
async function dropDb(n0, name = n0.name) {
  await closeVerifier(name);
  const a = new Client({ connectionString: urlFor(n0.ownerUrl, "postgres") }); await a.connect();
  try { await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); } finally { await a.end(); }
}
// Ledger key pairs (Ed25519) by key id; reuse the same pairs to build another setup with the same keys.
const keyPairs = (kids = ["LEDGER01"]) => Object.fromEntries(kids.map((k) => [k, generateKeyPair()]));
const keyEnv = (pairs, signing = Object.keys(pairs)) => ({ N0_LEDGER_VERIFY_KEYS: Object.entries(pairs).map(([k, p]) => `${k}=${p.pub}`).join(","), N0_LEDGER_SIGNING_KEYS: signing.map((k) => `${k}=${pairs[k].seed}`).join(",") });
const keyOpts = (pairs, signing = Object.keys(pairs)) => ({ verifyKeys: Object.entries(pairs).map(([k, p]) => [k, p.pub]), signingKeys: signing.map((k) => [k, pairs[k].seed]) });
// Ledger locations (three separate directories) and key pairs for a test database. The temp directory is registered for removal at process exit.
const bases = [];
process.on("exit", () => { for (const b of bases) { try { fs.rmSync(b, { recursive: true, force: true }); } catch { /* best effort */ } } });
function ledgerSetup(n0, { mirror = false, pairs = keyPairs() } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "n0-ledger-")); bases.push(base);
  const opts = { dir: path.join(base, "ledger"), checkpointDir: path.join(base, "checkpoint"), mirrorDir: mirror ? path.join(base, "mirror") : null, identity: n0.identity, ...keyOpts(pairs) };
  const env = { N0_LEDGER_DIR: opts.dir, N0_CHECKPOINT_DIR: opts.checkpointDir, ...keyEnv(pairs), N0_IDENTITY_ID: n0.identity, ...(mirror ? { N0_LEDGER_MIRROR_DIR: opts.mirrorDir } : {}) };
  if (n0.verifierUrl) opts.attest = async (c, readerOptions) => {
    const name = (await c.query("SELECT current_database() AS db")).rows[0].db;
    const pool = new Pool({ connectionString: urlFor(n0.verifierUrl, name), max: 1 });
    try { await createVerifier(pool, createLedger(readerOptions))(); } finally { await pool.end(); }
  };
  return { base, opts, env, pairs };
}
// Appends directly to a ledger at its own current head (library-level tests; production code appends only at the database anchor).
function appendAtHead(ledger, op, ref, how = "SUBJECT") { const st = ledger.verify(); return ledger.append(op, ref, how, { genesis: st.genesisSig, seq: st.seq, head: st.head }); }
// The real provisioning step (explicit genesis + database binding).
const servers = new Map();
async function closeVerifier(name) {
  const running = servers.get(name);
  if (!running) return;
  servers.delete(name);
  await new Promise(resolve => running.server.close(resolve));
  await running.pool.end();
}
async function fixtureVerifier(n0, ls, name = n0.name) {
  await closeVerifier(name);
  const pool = new Pool({ connectionString: urlFor(n0.verifierUrl, name), max: 2 });
  const server = verifierServer(createVerifier(pool, createLedger({ ...ls.opts, signingKeys: [] })), () => {});
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  server.unref();
  servers.set(name, { server, pool });
  return "http://127.0.0.1:" + server.address().port + "/verify";
}
async function initLedger(n0, ls) {
  const initialized = await ledgerInit({ ...ls.env, N0_OWNER_DATABASE_URL: n0.ownerUrl }, true);
  ls.env.N0_VERIFIER_URL = await fixtureVerifier(n0, ls);
  return initialized;
}
module.exports = { fixtureVerifier, hex, urlFor, n0ClusterEnv, makeN0Db, dropDb, ledgerSetup, initLedger, keyPairs, keyEnv, keyOpts, appendAtHead };
