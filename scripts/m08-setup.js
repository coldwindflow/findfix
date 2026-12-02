"use strict";
// FINDFIX-M08: development-only. Creates (if absent) the synthetic database named by DATABASE_URL on the LOCAL cluster, applies migrations and grants.
// Never drops anything; refuses non-local hosts and the developer/acceptance databases of other worktrees.
const { Client } = require("pg");
const { config } = require("../server/config");
const { migrate } = require("./migrate");
const { grant } = require("./grant-app");
(async () => {
  config();
  const owner = new URL(process.env.MIGRATION_DATABASE_URL), app = new URL(process.env.DATABASE_URL);
  const name = app.pathname.slice(1);
  if (!["127.0.0.1", "localhost"].includes(owner.hostname)) throw new Error("local development cluster only");
  if (!/^findfix_m08[a-z0-9_]*$/.test(name) || owner.pathname !== app.pathname) throw new Error("expected a findfix_m08* database in both URLs");
  const admin = new Client({ connectionString: Object.assign(new URL(owner.href), { pathname: "/postgres" }).href });
  await admin.connect();
  const exists = (await admin.query("SELECT 1 FROM pg_database WHERE datname=$1", [name])).rowCount;
  if (!exists) await admin.query(`CREATE DATABASE "${name}"`);
  await admin.end();
  await migrate();
  await grant();
  console.log(`${name}: ${exists ? "already existed (migrations re-applied idempotently)" : "created"}`);
})().catch((e) => { console.error(e.message); process.exit(1); });
