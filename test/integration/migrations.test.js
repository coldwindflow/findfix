const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const exec = promisify(execFile);
const { migrate } = require("../../scripts/migrate");
const { database } = require("../../server/db");
test("migrations are reproducible, checksum-protected and transactional; backup restore retains data, totals and tenant isolation", async () => {
  const url = new URL(process.env.MIGRATION_DATABASE_URL);
  assert.match(
    url.pathname,
    /^\/findfix_test_[a-f0-9]+$/,
    "Run via isolated test runner",
  );
  const admin = new Client({ connectionString: url.href });
  await admin.connect();
  const restoreName = `findfix_restore_${crypto.randomBytes(8).toString("hex")}`;
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "findfix-migration-"),
  );
  const dumpDir = path.resolve(".local/backups");
  fs.mkdirSync(dumpDir, { recursive: true });
  const dump = path.join(dumpDir, restoreName + ".dump");
  let created = false;
  try {
    await migrate();
    const before = (
      await admin.query("SELECT count(*)::int AS n FROM schema_migrations")
    ).rows[0].n;
    assert.equal(
      before,
      fs
        .readdirSync(path.resolve("migrations"))
        .filter((n) => n.endsWith(".sql")).length,
    );
    const broken = path.join(directory, "999_failure.sql");
    fs.writeFileSync(
      broken,
      "CREATE TABLE migration_probe(id int); SELECT missing_column FROM migration_probe;",
    );
    await assert.rejects(migrate(url.href, directory), { code: "42703" });
    assert.equal(
      (await admin.query("SELECT to_regclass('migration_probe') AS name"))
        .rows[0].name,
      null,
    );
    assert.equal(
      (await admin.query("SELECT count(*)::int AS n FROM schema_migrations"))
        .rows[0].n,
      before,
    );
    fs.writeFileSync(broken, "CREATE TABLE migration_probe(id int);");
    await migrate(url.href, directory);
    fs.appendFileSync(broken, "\n-- checksum mutation");
    await assert.rejects(migrate(url.href, directory), /checksum mismatch/);
    // Synthetic persisted rows in two tenants, plus a price to reconcile after restore.
    const tenants = [];
    for (let i = 0; i < 2; i++)
      tenants.push(
        (
          await admin.query(
            "INSERT INTO tenants(name,slug) VALUES($1,$2) RETURNING id",
            [
              `Restore synthetic ${i}`,
              `restore-${crypto.randomBytes(6).toString("hex")}`,
            ],
          )
        ).rows[0].id,
      );
    for (const tenant of tenants)
      await admin.query(
        "INSERT INTO services(tenant_id,name,price_satang,first_min,additional_min) VALUES($1,'Restore synthetic service',76543,60,30)",
        [tenant],
      );
    const user = (
      await admin.query(
        "INSERT INTO users(email,name,password_hash) VALUES($1,'Restore synthetic','disabled') RETURNING id",
        [`restore-${crypto.randomUUID()}@example.test`],
      )
    ).rows[0];
    const sessionToken = crypto.randomBytes(32).toString("hex");
    await admin.query(
      "INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'owner')",
      [tenants[0], user.id],
    );
    await admin.query(
      "INSERT INTO sessions(token_hash,tenant_id,user_id,csrf_token) VALUES($1,$2,$3,$4)",
      [
        require("../../server/lib").hash(sessionToken),
        tenants[0],
        user.id,
        "synthetic-csrf",
      ],
    );
    const expected = (
      await admin.query(
        "SELECT count(*)::int AS n,sum(price_satang)::text AS total FROM services",
      )
    ).rows[0];
    const pgBin =
      process.platform === "win32"
        ? "C:\\Program Files\\PostgreSQL\\18\\bin"
        : "";
    const exe = (name) => (pgBin ? path.join(pgBin, name + ".exe") : name);
    const env = {
      ...process.env,
      PGHOST: url.hostname,
      PGPORT: url.port || "5432",
      PGUSER: decodeURIComponent(url.username),
      PGPASSWORD: decodeURIComponent(url.password),
    };
    await exec(
      exe("pg_dump"),
      ["--format=custom", "--file", dump, "--dbname", url.pathname.slice(1)],
      { env, windowsHide: true },
    );
    await admin.query(`CREATE DATABASE "${restoreName}"`);
    created = true;
    await exec(
      exe("pg_restore"),
      ["--exit-on-error", "--dbname", restoreName, dump],
      { env, windowsHide: true },
    );
    const restoredUrl = new URL(url);
    restoredUrl.pathname = "/" + restoreName;
    const restored = new Client({ connectionString: restoredUrl.href });
    await restored.connect();
    try {
      assert.deepEqual(
        (
          await restored.query(
            "SELECT count(*)::int AS n,sum(price_satang)::text AS total FROM services",
          )
        ).rows[0],
        expected,
      );
      assert.equal(
        (
          await restored.query(
            "SELECT count(*)::int AS n FROM schema_migrations",
          )
        ).rows[0].n,
        before + 1,
      );
    } finally {
      await restored.end();
    }
    const runtime = new URL(process.env.DATABASE_URL);
    runtime.pathname = "/" + restoreName;
    const db = database(runtime.href);
    const scoped = (work) =>
      db.tx(null, async (c) => {
        await require("../../server/auth").context(c, {
          method: "GET",
          headers: { cookie: `ff_session=${sessionToken}` },
        });
        return work(c);
      });
    try {
      const rows = await scoped((c) =>
        c.query("SELECT tenant_id,price_satang FROM services"),
      );
      assert.equal(rows.rowCount, 1);
      assert.equal(rows.rows[0].tenant_id, tenants[0]);
      assert.equal(rows.rows[0].price_satang, 76543);
      assert.equal((await db.pool.query("SELECT * FROM services")).rowCount, 0);
      assert.equal(
        (
          await scoped((c) =>
            c.query(
              "UPDATE services SET price_satang=1 WHERE tenant_id=$1 RETURNING *",
              [tenants[1]],
            ),
          )
        ).rowCount,
        0,
      );
    } finally {
      await db.pool.end();
    }
  } finally {
    if (created && /^findfix_restore_[0-9a-f]{16}$/.test(restoreName))
      await admin.query(`DROP DATABASE "${restoreName}" WITH (FORCE)`);
    await admin.end();
    // Only files created by this test; no recursive deletion or user data cleanup.
    const file = path.join(directory, "999_failure.sql");
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(directory);
  }
});
