"use strict";
// DOC-002-F1: canonical intake channels, immutable source, platform-controlled activation, migration/rollback safety.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");
const { migrate } = require("../../scripts/migrate");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("job source integrity: active channels only, immutable source, zero OWN commission", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID() });
  const ok = async (m, p, b, s, status = 201) => {
    const r = await req(m, p, b, s);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  try {
    await admin.query("DELETE FROM auth_limits");
    const owner = await h.register("source");
    const other = await h.register("source2");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await ok("POST", "/api/services", { name: "Svc", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
    const tech = await h.invite(owner, "technician", "s1");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
    const customer = await h.invite(owner, "customer", "sc");
    const profile = await ok("POST", "/api/customer-profile", { name: "C" }, customer);
    const site = await ok("POST", "/api/sites", { name: "S", address: "Synthetic" }, customer);
    const items = [{ service_id: svc.id, quantity: 1 }];
    let offset = 2;
    const book = async (extra, session = owner) => {
      const date = day(offset++);
      const quote = await ok("POST", "/api/availability", { date, items }, session);
      return req("POST", "/api/jobs", { date, minute: 600, site_id: site.id, customer_id: profile.id, items, quote_fingerprint: quote.quote_fingerprint, technician_id: tech.user_id, ...extra }, session);
    };
    const activeOf = async (session) => (await ok("GET", "/api/channels", undefined, session, 200)).filter((c) => c.active).map((c) => c.channel);

    await t.test("OWN is the default and customers cannot choose a channel", async () => {
      const staffJob = await book({});
      assert.equal(staffJob.status, 201, JSON.stringify(staffJob.data));
      assert.equal(staffJob.data.source, "OWN");
      const own = await book({ source: "MARKETPLACE" }, customer);
      assert.equal(own.status, 201, JSON.stringify(own.data));
      assert.equal(own.data.source, "OWN", "customer input never selects a channel");
    });

    await t.test("REFERRAL and unknown values are rejected; inactive channels return CHANNEL_INACTIVE", async () => {
      const legacy = await book({ source: "REFERRAL" });
      assert.deepEqual([legacy.status, legacy.data.error], [400, "INVALID_SOURCE"]);
      assert.equal((await book({ source: "bogus" })).data.error, "INVALID_SOURCE");
      for (const source of ["MARKETPLACE", "FINDFIX_MANAGED", "JOB_EXCHANGE"]) {
        const r = await book({ source });
        assert.deepEqual([r.status, r.data.error], [403, "CHANNEL_INACTIVE"], source);
      }
      assert.deepEqual(await activeOf(owner), ["OWN"]);
      assert.equal((await h.request("GET", "/api/channels", undefined, customer)).status, 403);
    });

    await t.test("tenant staff cannot activate channels, directly or through the API", async () => {
      for (const sql of [
        "INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES(public.authenticated_tenant(),'JOB_EXCHANGE',true,'self')",
        "UPDATE tenant_channels SET active=true",
        "DELETE FROM tenant_channels",
      ])
        await assert.rejects(h.tenantTx(owner, (c) => c.query(sql)), { code: "42501" }, sql);
      for (const method of ["POST", "PATCH", "PUT"])
        assert.ok((await h.request(method, "/api/channels", { channel: "JOB_EXCHANGE", active: true }, owner)).status >= 400, method);
      assert.deepEqual(await activeOf(owner), ["OWN"]);
    });

    await t.test("a platform-activated channel is usable only by that tenant; the database trigger backs the API", async () => {
      await admin.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'JOB_EXCHANGE',true,'synthetic fixture')", [owner.tenant_id]);
      const r = await book({ source: "JOB_EXCHANGE" });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      assert.equal(r.data.source, "JOB_EXCHANGE");
      assert.equal(r.data.marketplace_fee_satang, 0);
      assert.deepEqual(await activeOf(owner), ["OWN", "JOB_EXCHANGE"]);
      assert.deepEqual(await activeOf(other), ["OWN"]);
      await admin.query("UPDATE tenant_channels SET active=false WHERE tenant_id=$1", [owner.tenant_id]);
      assert.equal((await book({ source: "JOB_EXCHANGE" })).data.error, "CHANNEL_INACTIVE", "deactivation takes effect immediately");
      await assert.rejects(
        admin.query("INSERT INTO jobs(tenant_id,customer_id,site_id,source,mode,state,start_at,duration_min,buffer_min,units,price_satang,snapshot) SELECT tenant_id,customer_id,site_id,'MARKETPLACE','scheduled','SEARCHING',now(),60,0,1,1,'{}' FROM jobs WHERE id=$1", [r.data.id]),
        /CHANNEL_INACTIVE/,
        "trigger applies even to the owner role",
      );
    });

    await t.test("source and legacy_source are immutable and OWN can never carry a fee", async () => {
      const job = (await ok("GET", "/api/jobs", undefined, owner, 200)).find((j) => j.source === "OWN");
      for (const sql of ["UPDATE jobs SET source='MARKETPLACE'", "UPDATE jobs SET legacy_source='REFERRAL'"])
        await assert.rejects(h.tenantTx(owner, (c) => c.query(sql + " WHERE id=$1", [job.id])), /JOB_SOURCE_IMMUTABLE/, sql);
      await assert.rejects(admin.query("UPDATE jobs SET source='JOB_EXCHANGE' WHERE id=$1", [job.id]), /JOB_SOURCE_IMMUTABLE/, "owner role is bound too");
      await assert.rejects(admin.query("UPDATE jobs SET marketplace_fee_satang=1 WHERE id=$1", [job.id]), { code: "23514" });
      const after = (await admin.query("SELECT source,marketplace_fee_satang FROM jobs WHERE id=$1", [job.id])).rows[0];
      assert.deepEqual(after, { source: "OWN", marketplace_fee_satang: 0 });
    });
  } finally {
    await h.close();
    await admin.end();
  }
});

test("migration 020 stops on legacy REFERRAL rows, applies cleanly otherwise and rolls back safely", async () => {
  const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL);
  const name = `findfix_test_${crypto.randomBytes(8).toString("hex")}`;
  const admin = new Client({ connectionString: ownerUrl.href });
  await admin.connect();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ff-020-"));
  const live = path.resolve("migrations");
  const before = path.join(dir, "before");
  fs.mkdirSync(before);
  for (const f of fs.readdirSync(live).filter((n) => n.endsWith(".sql") && n < "020"))
    fs.copyFileSync(path.join(live, f), path.join(before, f));
  await admin.query(`CREATE DATABASE "${name}"`);
  ownerUrl.pathname = "/" + name;
  const db = new Client({ connectionString: ownerUrl.href });
  try {
    await migrate(ownerUrl.href, before);
    await db.connect();
    const tenant = (await db.query("INSERT INTO tenants(name,slug) VALUES('Synthetic','legacy-synth') RETURNING id")).rows[0].id;
    const customer = (await db.query("INSERT INTO customers(tenant_id,name) VALUES($1,'C') RETURNING id", [tenant])).rows[0].id;
    const site = (await db.query("INSERT INTO sites(tenant_id,customer_id,name,address) VALUES($1,$2,'S','A') RETURNING id", [tenant, customer])).rows[0].id;
    const insert = (source) => db.query("INSERT INTO jobs(tenant_id,customer_id,site_id,source,mode,state,start_at,duration_min,buffer_min,units,price_satang,snapshot) VALUES($1,$2,$3,$4,'scheduled','SEARCHING',now(),60,0,1,100,'{}') RETURNING id", [tenant, customer, site, source]);
    const legacy = (await insert("REFERRAL")).rows[0].id;
    const own = (await insert("OWN")).rows[0].id;

    await assert.rejects(migrate(ownerUrl.href, live), /legacy REFERRAL job\(s\) need an explicit mapping/);
    assert.equal((await db.query("SELECT count(*)::int n FROM schema_migrations WHERE name LIKE '020%'")).rows[0].n, 0, "nothing recorded");
    assert.equal((await db.query("SELECT source FROM jobs WHERE id=$1", [legacy])).rows[0].source, "REFERRAL", "legacy row untouched");
    assert.equal((await db.query("SELECT to_regclass('tenant_channels') t")).rows[0].t, null, "migration is atomic");

    await db.query("DELETE FROM jobs WHERE id=$1", [legacy]); // stands in for an explicit human mapping decision
    await migrate(ownerUrl.href, live);
    assert.equal((await db.query("SELECT source FROM jobs WHERE id=$1", [own])).rows[0].source, "OWN", "history preserved");

    const down = fs.readFileSync(path.join(live, "rollback/020_job_source_integrity.down.sql"), "utf8");
    await db.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'JOB_EXCHANGE',true,'fixture')", [tenant]);
    const used = (await insert("JOB_EXCHANGE")).rows[0].id;
    await assert.rejects(db.query(down), /rollback refused/);
    await db.query("DELETE FROM jobs WHERE id=$1", [used]);
    await db.query(down);
    assert.equal((await db.query("SELECT to_regclass('tenant_channels') t")).rows[0].t, null);
    await assert.rejects(insert("FINDFIX_MANAGED"), { code: "23514" });
    assert.equal((await db.query("SELECT source FROM jobs WHERE id=$1", [own])).rows[0].source, "OWN");
    await migrate(ownerUrl.href, live); // re-applies cleanly after rollback
    assert.equal((await db.query("SELECT count(*)::int n FROM schema_migrations WHERE name LIKE '020%'")).rows[0].n, 1);
  } finally {
    await db.end().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
    if (/^findfix_test_[0-9a-f]{16}$/.test(name)) await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    await admin.end();
  }
});
