"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { config } = require("../server/config");
async function migrate(
  url = process.env.MIGRATION_DATABASE_URL,
  directory = path.join(__dirname, "../migrations"),
) {
  config({ ...process.env, DATABASE_URL: url });
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock(7710142)");
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    for (const name of fs
      .readdirSync(directory)
      .filter((n) => n.endsWith(".sql"))
      .sort()) {
      const sql = fs
        .readFileSync(path.join(directory, name), "utf8")
        .replace(/\r\n/g, "\n");
      const checksum = crypto.createHash("sha256").update(sql).digest("hex");
      const previous = await client.query(
        "SELECT checksum FROM schema_migrations WHERE name=$1",
        [name],
      );
      if (previous.rowCount) {
        if (previous.rows[0].checksum !== checksum)
          throw new Error(`Migration checksum mismatch: ${name}`);
        continue;
      }
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO schema_migrations(name,checksum) VALUES($1,$2)",
          [name, checksum],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
      console.log(`Applied ${name}`);
    }
  } finally {
    await client.end();
  }
}
if (require.main === module)
  migrate().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
module.exports = { migrate };
