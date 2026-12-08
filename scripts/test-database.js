"use strict";
const { Client } = require("pg");
const crypto = require("node:crypto");
const { config } = require("../server/config");
const { migrate } = require("./migrate");
const { grant } = require("./grant-app");
async function withTestDatabase(work) {
  const original = {
    DATABASE_URL: process.env.DATABASE_URL,
    MIGRATION_DATABASE_URL: process.env.MIGRATION_DATABASE_URL,
    NODE_ENV: process.env.NODE_ENV,
  };
  config();
  config({ ...process.env, DATABASE_URL: original.MIGRATION_DATABASE_URL });
  const name = `findfix_test_${crypto.randomBytes(8).toString("hex")}`;
  const ownerUrl = new URL(original.MIGRATION_DATABASE_URL),
    appUrl = new URL(original.DATABASE_URL),
    admin = new Client({ connectionString: ownerUrl.href });
  await admin.connect();
  let created = false;
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    created = true;
    ownerUrl.pathname = "/" + name;
    appUrl.pathname = "/" + name;
    process.env.DATABASE_URL = appUrl.href;
    process.env.MIGRATION_DATABASE_URL = ownerUrl.href;
    process.env.NODE_ENV = "test";
    await migrate();
    await grant();
    return await work({ name, ownerUrl: ownerUrl.href, appUrl: appUrl.href });
  } finally {
    for (const [key, value] of Object.entries(original))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    // PostgreSQL waits for the test pool's sockets to drain. Forcing termination races pg.Pool.end()
    // and can emit an idle-client error after the browser assertions already passed.
    try {
      if (created && /^findfix_test_[0-9a-f]{16}$/.test(name))
        await admin.query(`DROP DATABASE "${name}"`);
    } finally {
      await admin.end();
    }
  }
}
module.exports = { withTestDatabase };
