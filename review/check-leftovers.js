"use strict";
// Lists disposable N0 test databases and the admin role's attributes on the dedicated N0 cluster (read-only). Prints no secrets.
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { Client } = require("pg");
const { n0ClusterEnv, urlFor } = require("../test/isolated/n0-support");
(async () => {
  const E = n0ClusterEnv();
  const c = new Client({ connectionString: urlFor(E.N0_OWNER_DATABASE_URL, "postgres") }); await c.connect();
  try {
    const dbs = (await c.query("SELECT datname FROM pg_database WHERE datname LIKE 'findfix_n0_t_%' ORDER BY 1")).rows.map((r) => r.datname);
    const role = (await c.query("SELECT rolname,rolcanlogin,rolconnlimit,rolsuper,rolbypassrls,rolinherit FROM pg_roles WHERE rolname='findfix_n0_admin'")).rows[0];
    console.log(JSON.stringify({ disposable_databases: dbs, admin_role: role }));
  } finally { await c.end(); }
  const tmp = fs.readdirSync(os.tmpdir()).filter((x) => /^(n0r-ledger-|n0-ledger-)/.test(x));
  console.log(JSON.stringify({ temp_ledger_dirs: tmp }));
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
