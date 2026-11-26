"use strict";
const { Pool } = require("pg");
function database(connectionString) {
  const pool = new Pool({
    connectionString,
    max: 12,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
  });
  async function tx(tenantId, work) {
    const client = await pool.connect();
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
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  return { pool, tx };
}
module.exports = { database };
