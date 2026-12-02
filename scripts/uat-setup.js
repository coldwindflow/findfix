"use strict";
// FINDFIX-UAT-001: development-only. Creates (if absent) the SEPARATE acceptance database `findfix_uat` next to the developer database, applies the migrations and grants.
// It never touches an existing database, never drops anything, and refuses anything but the local development cluster.
const { Client } = require("pg");
const { config } = require("../server/config");
const { migrate } = require("./migrate");
const { grant } = require("./grant-app");
const NAME = process.env.UAT_DB_NAME || "findfix_uat";
if (!/^findfix_uat[a-z0-9_]*$/.test(NAME)) throw new Error("UAT_DB_NAME must be findfix_uat or findfix_uat_*");
(async () => {
  config();
  const owner = new URL(process.env.MIGRATION_DATABASE_URL), app = new URL(process.env.DATABASE_URL);
  if (!["127.0.0.1", "localhost"].includes(owner.hostname)) throw new Error("local development cluster only");
  const admin = new Client({ connectionString: owner.href });
  await admin.connect();
  const exists = (await admin.query("SELECT 1 FROM pg_database WHERE datname=$1", [NAME])).rowCount;
  if (!exists) await admin.query(`CREATE DATABASE "${NAME}"`);
  await admin.end();
  owner.pathname = "/" + NAME; app.pathname = "/" + NAME;
  process.env.MIGRATION_DATABASE_URL = owner.href; process.env.DATABASE_URL = app.href;
  await migrate();
  await grant();
  console.log(`${NAME}: ${exists ? "already existed (migrations re-applied idempotently)" : "created"}`);
})().catch((e) => { console.error(e.message); process.exit(1); });
