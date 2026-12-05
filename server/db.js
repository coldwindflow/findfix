"use strict";
const { Pool } = require("pg");
// A connection the database ends (restart, failover, administrator command, network loss) must never stop the process:
//  - an idle pooled connection that fails is reported here; pg-pool has already removed it, and the next checkout opens a new one;
//  - a connection that fails while a transaction holds it is destroyed on release, never returned to the pool;
//  - a failed ROLLBACK never replaces the error that caused it.
function database(connectionString, { log = require("./ops").log } = {}) {
  const pool = new Pool({
    connectionString,
    max: 12,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
  });
  pool.on("error", (error) =>
    log("warn", "database connection lost while idle", { code: error.code || null }),
  );
  async function tx(tenantId, work) {
    const client = await pool.connect();
    let broken = null;
    const onError = (error) => {
      broken = error;
    };
    client.on("error", onError);
    try {
      await client.query("BEGIN");
      if (tenantId)
        throw new Error(
          "Use an authenticated signed context inside the transaction",
        );
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      if (!broken) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          broken = rollbackError;
        }
      }
      throw error;
    } finally {
      client.removeListener("error", onError);
      client.release(broken || undefined);
    }
  }
  return { pool, tx };
}
module.exports = { database };
