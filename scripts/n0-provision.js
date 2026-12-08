"use strict";
// FINDFIX-N0-HARDENING-001: provisions the DEDICATED N0 database (idempotent, never drops anything).
//   node --env-file=.env.n0 scripts/n0-provision.js                  schema + runtime privileges + identity + connection lock
//   node --env-file=.env.n0 scripts/n0-provision.js operator <name> <ADMIN|VIEWER>   creates an operator and prints its token ONCE (only the hash is stored)
//   node --env-file=.env.n0 scripts/n0-provision.js ledger-init --confirm-new-ledger   EXPLICIT, one-time creation of the erasure ledger genesis (bound to N0_IDENTITY_ID)
//                                                    and its binding in the database. Refused when a ledger, checkpoint or binding already exists: a lost ledger is never silently recreated.
//   node scripts/n0-provision.js ledger-keygen <KID> --out <file>   generates an Ed25519 ledger key pair: the PRIVATE seed is written only to the new owner-only file
//                                                    (for the secret store of the N0 service / ADMIN host), the public key is printed (for N0_LEDGER_VERIFY_KEYS everywhere).
// The administration role findfix_n0_admin (n0_002) gets only server/n0-privileges.js ADMIN; when N0_ADMIN_DATABASE_URL is set its password is (re)set from it.
// The runtime role (findfix_app of THIS cluster) receives only the privileges the pre-registration edge needs; every other table is unreachable, with or without the signing key.
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { migrate } = require("./migrate");
const { grant } = require("./grant-app");

const fs = require("node:fs");
const { RUNTIME, ADMIN, ADMIN_COLUMNS, FUNCTIONS, ADMIN_FUNCTIONS } = require("../server/n0-privileges");
const { createLedger, generateKeyPair } = require("../server/n0-ledger");
const { secureFile, aclProblems } = require("../server/fs-secure");
const { ledgerFromEnv } = require("../server/n0-config");
const { bindLedger } = require("../server/n0-reconcile");
// Reduces the runtime role of the connected database to the N0 set (also used by the tests on a disposable database).
async function restrictRuntime(c) {
    await c.query("REVOKE ALL ON ALL TABLES IN SCHEMA public FROM findfix_app");
    await c.query("REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM findfix_app");
    await c.query("REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM findfix_app");
    for (const [t, p] of Object.entries(RUNTIME)) await c.query(`GRANT ${p} ON public.${t} TO findfix_app`);
    for (const f of FUNCTIONS) await c.query(`GRANT EXECUTE ON FUNCTION public.${f} TO findfix_app`);
    // No other SECURITY DEFINER helper is callable by anyone but its owner in this dedicated database.
    const names = FUNCTIONS.map((x) => x.slice(0, x.indexOf("(")));
    for (const r of (await c.query("SELECT p.oid::regprocedure::text AS f FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','authz') AND p.prosecdef AND NOT (p.proname = ANY($1::text[]))", [names])).rows) await c.query(`REVOKE EXECUTE ON FUNCTION ${r.f} FROM PUBLIC, findfix_app`);
}
// Reduces the administration role to the ADMIN set (no definer functions, no ownership, no superuser).
async function restrictAdmin(c, db) {
  await c.query("REVOKE ALL ON ALL TABLES IN SCHEMA public FROM findfix_n0_admin");
  await c.query("REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM findfix_n0_admin");
  await c.query("REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM findfix_n0_admin");
  for (const [t, p] of Object.entries(ADMIN)) await c.query(`GRANT ${p} ON public.${t} TO findfix_n0_admin`);
  for (const [p, t] of ADMIN_COLUMNS) await c.query(`GRANT ${p} ON public.${t} TO findfix_n0_admin`);
  for (const fn of ADMIN_FUNCTIONS) await c.query(`GRANT EXECUTE ON FUNCTION public.${fn} TO findfix_n0_admin`);
  await c.query("GRANT USAGE ON SCHEMA public TO findfix_n0_admin");
  if (db) await c.query(`GRANT CONNECT ON DATABASE ${db} TO findfix_n0_admin`);
}
async function verifierLogin(c, env, db) {
  await c.query("GRANT USAGE ON SCHEMA public TO findfix_n0_verifier");
  await c.query(`GRANT CONNECT ON DATABASE ${db} TO findfix_n0_verifier`);
  if (!env.N0_VERIFIER_DATABASE_URL) return false;
  const u = new URL(env.N0_VERIFIER_DATABASE_URL);
  const runtime = new URL(env.DATABASE_URL), owner = new URL(env.N0_OWNER_DATABASE_URL);
  const pw = decodeURIComponent(u.password);
  const otherPasswords = [runtime, owner, ...(env.N0_ADMIN_DATABASE_URL ? [new URL(env.N0_ADMIN_DATABASE_URL)] : [])].map(role => decodeURIComponent(role.password));
  if (u.username !== "findfix_n0_verifier" || u.pathname !== owner.pathname || u.host !== owner.host || pw.length < 24 || otherPasswords.includes(pw))
    throw new Error("N0_VERIFIER_DATABASE_URL must name the same N0 instance with a dedicated verifier password of at least 24 characters");
  await c.query(`ALTER ROLE findfix_n0_verifier LOGIN CONNECTION LIMIT 4 PASSWORD ${c.escapeLiteral(pw)}`);
  return true;
}
async function adminLogin(c, env) {
  if (!env.N0_ADMIN_DATABASE_URL) return false;
  const u = new URL(env.N0_ADMIN_DATABASE_URL);
  if (decodeURIComponent(u.username) !== "findfix_n0_admin" || u.pathname.slice(1) !== env.N0_DATABASE_NAME) throw new Error("N0_ADMIN_DATABASE_URL must use findfix_n0_admin on the N0 database");
  const pw = decodeURIComponent(u.password);
  if (pw.length < 24) throw new Error("the findfix_n0_admin password must have at least 24 characters");
  await c.query(`ALTER ROLE findfix_n0_admin LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 4 PASSWORD ${c.escapeLiteral(pw)}`);
  return true;
}
// Explicit, authorized, one-time ledger creation (never part of normal startup).
async function ledgerInit(env, confirmed) {
  if (!confirmed) throw Object.assign(new Error("ledger-init creates a NEW erasure ledger; pass --confirm-new-ledger (never use it to replace a lost ledger: restore the ledger from its backup instead)"), { code: "CONFIRMATION_REQUIRED" });
  const l = ledgerFromEnv(env);
  if (env.NODE_ENV === "production" && !l.mirrorDir) throw Object.assign(new Error("a production ledger is created with its independent mirror (N0_LEDGER_MIRROR_DIR)"), { code: "MIRROR_REQUIRED" });
  const c = new Client({ connectionString: env.N0_OWNER_DATABASE_URL }); await c.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(548002)");
    const id = (await c.query("SELECT id::text FROM n0_identity")).rows[0];
    if (!id || id.id !== env.N0_IDENTITY_ID) throw Object.assign(new Error("identity mismatch: provision the N0 database first"), { code: "IDENTITY_MISMATCH" });
    if ((await c.query("SELECT 1 FROM n0_state WHERE key IN ('ledger_genesis','ledger_anchor','reconciled')")).rowCount) throw Object.assign(new Error("the database is already bound to a ledger"), { code: "LEDGER_BINDING_MISMATCH" });
    const ledger = createLedger(l), kid = ledger.activeKid, init = ledger.init(env.N0_IDENTITY_ID);
    await bindLedger(c, init, { mirror: !!l.mirrorDir }); // the mirror requirement is stored in the database, not left to each process's environment
    await c.query("INSERT INTO n0_admin_audit(operator,action,outcome,detail) VALUES('provision','ledger_init','OK',$1)", [{ kid, mirror: !!l.mirrorDir }]);
    await c.query("COMMIT");
    return { ledger: "initialised", kid, seq: init.seq, mirror: !!l.mirrorDir };
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { await c.end(); }
}
async function provision(env = process.env) {
  const ownerUrl = new URL(env.N0_OWNER_DATABASE_URL || ""), appUrl = new URL(env.DATABASE_URL || ""), db = ownerUrl.pathname.slice(1);
  if (!/^findfix_n0[a-z0-9_]*$/.test(db) || appUrl.pathname.slice(1) !== db || env.N0_DATABASE_NAME !== db) throw new Error("N0 database name must start with findfix_n0 and match DATABASE_URL, N0_OWNER_DATABASE_URL and N0_DATABASE_NAME");
  if (ownerUrl.hostname !== "127.0.0.1" || ownerUrl.port === "" || ownerUrl.port === (env.CORE_PG_PORT || "55432")) throw new Error("N0 must run on its own loopback cluster (port different from the Core cluster)");
  if (!/^[0-9a-f-]{36}$/.test(env.N0_IDENTITY_ID || "")) throw new Error("N0_IDENTITY_ID is required");
  process.env.DATABASE_URL = env.DATABASE_URL; process.env.MIGRATION_DATABASE_URL = env.N0_OWNER_DATABASE_URL;
  await migrate(env.N0_OWNER_DATABASE_URL, path.resolve(__dirname, "../migrations"));
  await migrate(env.N0_OWNER_DATABASE_URL, path.resolve(__dirname, "../n0-migrations"));
  await grant();
  const c = new Client({ connectionString: env.N0_OWNER_DATABASE_URL });
  await c.connect();
  try {
    await c.query("BEGIN");
    await restrictRuntime(c);
    await restrictAdmin(c, db);
    const adminLoginSet = await adminLogin(c, env);
    const verifierLoginSet = await verifierLogin(c, env, db);
    const id = (await c.query("SELECT id::text FROM n0_identity")).rows[0];
    if (id && id.id !== env.N0_IDENTITY_ID) throw new Error("this database already belongs to another N0 identity");
    if (!id) await c.query("INSERT INTO n0_identity(id,db_name) VALUES($1,$2)", [env.N0_IDENTITY_ID, db]);
    await c.query(`REVOKE CONNECT ON DATABASE ${db} FROM PUBLIC`);
    await c.query(`GRANT CONNECT ON DATABASE ${db} TO findfix_app`);
    await c.query("COMMIT");
    const left = (await c.query("SELECT count(*)::int n FROM information_schema.role_table_grants WHERE grantee='findfix_app' AND table_schema='public'")).rows[0].n;
    return { database: db, runtime_table_grants: left, allowed_tables: Object.keys(RUNTIME).length, admin_role_login: adminLoginSet, verifier_role_login: verifierLoginSet };
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { await c.end(); }
}
async function createOperator(env, name, role) {
  if (!["ADMIN", "VIEWER"].includes(role)) throw new Error("role must be ADMIN or VIEWER");
  const token = "n0op_" + crypto.randomBytes(32).toString("base64url");
  const c = new Client({ connectionString: env.N0_OWNER_DATABASE_URL }); await c.connect();
  try { await c.query("INSERT INTO n0_operators(name,role,token_hash) VALUES($1,$2,$3)", [name, role, crypto.createHash("sha256").update(token).digest("hex")]); } finally { await c.end(); }
  return token;
}
// New Ed25519 key pair for the ledger. The private seed never reaches the terminal.
function ledgerKeygen(kid, out) {
  if (!/^[A-Z][A-Z0-9]{7}$/.test(kid || "")) throw Object.assign(new Error("KID: a letter followed by 7 characters A-Z0-9"), { code: "USAGE" });
  if (!out) throw Object.assign(new Error("--out <file> is required (the private key is never printed)"), { code: "USAGE" });
  const k = generateKeyPair();
  fs.closeSync(fs.openSync(out, "wx", 0o600)); secureFile(out); // created empty and restricted BEFORE the secret is written
  const p = aclProblems(out); if (p.length) { fs.rmSync(out, { force: true }); throw Object.assign(new Error("could not restrict the key file: " + p.join("; ")), { code: "KEY_FILE_ACL" }); }
  fs.writeFileSync(out, `N0_LEDGER_SIGNING_KEYS=${kid}=${k.seed}\n# public key, add to N0_LEDGER_VERIFY_KEYS on every host: ${kid}=${k.pub}\n`, { flag: "r+" });
  return { kid, public_key: k.pub, private_key_file: out };
}
module.exports = { provision, restrictRuntime, restrictAdmin, verifierLogin, ledgerInit, ledgerKeygen, createOperator, RUNTIME };
if (require.main === module) (async () => {
  if (process.argv[2] === "ledger-keygen") { const i = process.argv.indexOf("--out"); console.log(JSON.stringify(ledgerKeygen(process.argv[3], i > 0 ? process.argv[i + 1] : null), null, 1)); return; }
  if (process.argv[2] === "ledger-init") { console.log(JSON.stringify(await ledgerInit(process.env, process.argv.includes("--confirm-new-ledger")), null, 1)); return; }
  if (process.argv[2] === "operator") { console.log(`operator ${process.argv[3]} created. Token (shown once, store it in a password manager): ${await createOperator(process.env, process.argv[3], process.argv[4])}`); return; }
  console.log(JSON.stringify(await provision(), null, 1));
})().catch((e) => { console.error(e.message); process.exit(1); });
