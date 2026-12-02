"use strict";
// FINDFIX-N0-HARDENING-001: provisions the DEDICATED N0 database (idempotent, never drops anything).
//   node --env-file=.env.n0 scripts/n0-provision.js                  schema + runtime privileges + identity + connection lock
//   node --env-file=.env.n0 scripts/n0-provision.js operator <name> <ADMIN|VIEWER>   creates an operator and prints its token ONCE (only the hash is stored)
// The runtime role (findfix_app of THIS cluster) receives only the privileges the pre-registration edge needs; every other table is unreachable, with or without the signing key.
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { migrate } = require("./migrate");
const { grant } = require("./grant-app");

const { RUNTIME, FUNCTIONS } = require("../server/n0-privileges");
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
    const id = (await c.query("SELECT id::text FROM n0_identity")).rows[0];
    if (id && id.id !== env.N0_IDENTITY_ID) throw new Error("this database already belongs to another N0 identity");
    if (!id) await c.query("INSERT INTO n0_identity(id,db_name) VALUES($1,$2)", [env.N0_IDENTITY_ID, db]);
    await c.query(`REVOKE CONNECT ON DATABASE ${db} FROM PUBLIC`);
    await c.query(`GRANT CONNECT ON DATABASE ${db} TO findfix_app`);
    await c.query("COMMIT");
    const left = (await c.query("SELECT count(*)::int n FROM information_schema.role_table_grants WHERE grantee='findfix_app' AND table_schema='public'")).rows[0].n;
    return { database: db, runtime_table_grants: left, allowed_tables: Object.keys(RUNTIME).length };
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { await c.end(); }
}
async function createOperator(env, name, role) {
  if (!["ADMIN", "VIEWER"].includes(role)) throw new Error("role must be ADMIN or VIEWER");
  const token = "n0op_" + crypto.randomBytes(32).toString("base64url");
  const c = new Client({ connectionString: env.N0_OWNER_DATABASE_URL }); await c.connect();
  try { await c.query("INSERT INTO n0_operators(name,role,token_hash) VALUES($1,$2,$3)", [name, role, crypto.createHash("sha256").update(token).digest("hex")]); } finally { await c.end(); }
  return token;
}
module.exports = { provision, restrictRuntime, createOperator, RUNTIME };
if (require.main === module) (async () => {
  if (process.argv[2] === "operator") { console.log(`operator ${process.argv[3]} created. Token (shown once, store it in a password manager): ${await createOperator(process.env, process.argv[3], process.argv[4])}`); return; }
  console.log(JSON.stringify(await provision(), null, 1));
})().catch((e) => { console.error(e.message); process.exit(1); });
