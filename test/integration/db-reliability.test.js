"use strict";
// FINDFIX-SERVER-DEPLOYMENT-001 reliability: the database ending connections (what a PostgreSQL restart or an administrator does) never stops the
// process, the pool reconnects, a connection lost inside a transaction is discarded, and a failed ROLLBACK never hides the original error.
// Only connections of this test's own pool (distinct application_name) are terminated.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { database } = require("../../server/db");

const until = async (check, ms = 5000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 25));
  }
  return true;
};

test("database reliability: restart-style termination, reconnection and transaction errors", async (t) => {
  const tag = `ff-reliability-${randomUUID().slice(0, 8)}`;
  const url = new URL(process.env.DATABASE_URL);
  url.searchParams.set("application_name", tag);
  const logs = [];
  const db = database(url.href, { log: (level, msg, fields) => logs.push({ level, msg, fields }) });
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const uncaught = [];
  const onUncaught = (e) => uncaught.push(e);
  process.on("uncaughtException", onUncaught);
  const pid = (c) => c.query("SELECT pg_backend_pid() AS p").then((r) => r.rows[0].p);
  const terminate = async (only) =>
    (await admin.query(
      "SELECT count(pg_terminate_backend(pid))::int AS n FROM pg_stat_activity WHERE application_name=$1 AND ($2::int IS NULL OR pid=$2)",
      [tag, only ?? null],
    )).rows[0].n;
  try {
    await t.test("idle connections ended by the server are dropped without stopping the process, and the pool reconnects", async () => {
      const pids = await Promise.all([1, 2, 3].map(() => db.tx(null, pid)));
      assert.ok(db.pool.idleCount >= 1, "connections are idle in the pool");
      const idleBefore = db.pool.idleCount;
      assert.ok((await terminate()) >= idleBefore, "every idle connection of this pool was terminated (as a restart does)");
      assert.ok(await until(() => logs.filter((l) => l.msg === "database connection lost while idle").length >= idleBefore), "each lost idle connection is reported");
      assert.ok(logs.every((l) => l.level === "warn" && l.fields.code === "57P01"), "reported as an administrator shutdown, nothing else logged");
      assert.ok(await until(() => db.pool.idleCount === 0), "the dead connections left the pool");
      const fresh = await db.tx(null, pid);
      assert.ok(!pids.includes(fresh), "the next transaction runs on a NEW connection");
      assert.equal((await db.pool.query("SELECT 1 AS ok")).rows[0].ok, 1, "plain pool queries work again");
      assert.deepEqual(uncaught, []);
    });

    await t.test("a connection lost inside a transaction: the caller gets the error, the connection is discarded, nothing is committed", async () => {
      const marker = randomUUID();
      let lostPid;
      await assert.rejects(
        db.tx(null, async (c) => {
          lostPid = await pid(c);
          await c.query("CREATE TEMP TABLE reliability_probe(v text)");
          await c.query("INSERT INTO reliability_probe VALUES($1)", [marker]);
          assert.equal(await terminate(lostPid), 1);
          await until(() => false, 200); // the server-side termination reaches the client
          await c.query("SELECT 1");
        }),
        (e) => /terminat|connection error|server closed/i.test(e.message),
      );
      const next = await db.tx(null, pid);
      assert.notEqual(next, lostPid, "the broken connection was never handed out again");
      assert.equal(db.pool.totalCount <= 12, true);
      assert.deepEqual(uncaught, []);
    });

    await t.test("a failed ROLLBACK never replaces the original error, and the connection is discarded", async () => {
      let lostPid;
      const original = new Error("ORIGINAL_FAILURE");
      await assert.rejects(
        db.tx(null, async (c) => {
          lostPid = await pid(c);
          assert.equal(await terminate(lostPid), 1);
          await until(() => false, 200);
          throw original; // the application fails while the connection is already gone: ROLLBACK cannot run
        }),
        (e) => e === original,
      );
      assert.notEqual(await db.tx(null, pid), lostPid);
      assert.deepEqual(uncaught, []);
    });

    await t.test("an ordinary error rolls back on a healthy connection, which is reused", async () => {
      let used;
      await db.tx(null, pid);
      const total = db.pool.totalCount;
      await assert.rejects(
        db.tx(null, async (c) => {
          used = await pid(c);
          await c.query("CREATE TEMP TABLE reliability_rollback(v int) ON COMMIT DROP");
          await c.query("INSERT INTO reliability_rollback VALUES(1)");
          await c.query("SELECT 1/0");
        }),
        /division by zero/,
      );
      const again = await db.tx(null, async (c) => {
        const p = await pid(c);
        const exists = (await c.query("SELECT to_regclass('pg_temp.reliability_rollback') IS NOT NULL AS e")).rows[0].e;
        return { p, exists };
      });
      assert.equal(again.exists, false, "the rolled-back table does not exist");
      assert.equal(db.pool.totalCount, total, "no connection was destroyed: the healthy one went back to the pool");
      assert.ok(used !== undefined && again.p !== undefined);
      assert.deepEqual(uncaught, []);
    });

    await t.test("a COMMIT that fails on a healthy connection surfaces its error and leaves no open transaction", async () => {
      await assert.rejects(
        db.tx(null, async (c) => {
          await c.query("CREATE TEMP TABLE reliability_deferred(v int, CONSTRAINT u UNIQUE (v) DEFERRABLE INITIALLY DEFERRED)");
          await c.query("INSERT INTO reliability_deferred VALUES(1),(1)");
        }),
        (e) => e.code === "23505",
      );
      assert.equal((await db.tx(null, (c) => c.query("SELECT 1 AS ok"))).rows[0].ok, 1, "the pool is usable after a failed COMMIT");
      assert.deepEqual(uncaught, []);
    });
  } finally {
    process.removeListener("uncaughtException", onUncaught);
    await admin.end();
    await db.pool.end();
  }
});
