"use strict";
// M02 Phase C: booking ticket and public tracking links on a real PostgreSQL database with synthetic data.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { randomUUID } = crypto;
const { Client } = require("pg");
const { harness } = require("./helpers");
const { config } = require("../../server/config");
const origin = () => config().origin;

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("public tracking: minimal projection, capability tokens, revocation, expiry, throttling and tenant isolation", async (t) => {
  const originalKey = process.env.TRACKING_LINK_KEY;
  process.env.TRACKING_LINK_KEY = crypto.randomBytes(32).toString("hex");
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID() });
  const ok = async (m, p, b, s, status = 201) => {
    const r = await req(m, p, b, s);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const publicRead = async (token, raw = false) => {
    const r = await fetch(`${origin()}/api/public/tracking`, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin() }, body: JSON.stringify({ token }) });
    return raw ? r : { status: r.status, data: await r.json() };
  };
  const tokenOf = (url) => new URLSearchParams(new URL(url).hash.slice(1)).get("t");
  try {
    await admin.query("DELETE FROM auth_limits");
    const setup = async (suffix) => {
      const owner = await h.register(suffix);
      await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
      const svc = await ok("POST", "/api/services", { name: "ล้างแอร์", price_satang: 123400, first_min: 60, additional_min: 30 }, owner);
      const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
      const tech = await h.invite(owner, "technician", suffix + "t");
      await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
      const login = await h.invite(owner, "customer", suffix + "c");
      const customer = await ok("POST", "/api/customers", { user_id: login.user_id, name: "คุณลับ นามสมมติ", phone: "0899999999", email: "secret-customer@example.test" }, owner);
      const site = await ok("POST", "/api/sites", { name: "บ้านลับ", address: "99/9 ที่อยู่ลับสังเคราะห์", customer_id: customer.id }, owner);
      const items = [{ service_id: svc.id, quantity: 1 }];
      let offset = 3;
      const book = async () => {
        const date = day(offset++);
        const quote = await ok("POST", "/api/availability", { date, items }, owner);
        return ok("POST", "/api/jobs", { date, minute: 600, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: quote.quote_fingerprint, technician_id: tech.user_id }, owner);
      };
      return { owner, tech, login, customer, book };
    };
    const A = await setup("trka");
    const B = await setup("trkb");
    const jobA = await A.book();
    const jobB = await B.book();
    const urlOf = async (s, job) => (await ok("GET", `/api/jobs/${job.id}/ticket`, undefined, s, 200)).tracking_url;

    await t.test("the booking notification carries the link; the link is a fragment URL that reveals only a minimal projection", async () => {
      const inbox = await ok("GET", "/api/notifications", undefined, A.login, 200);
      const confirmation = inbox.find((n) => n.event_type === "booking.confirmation");
      const url = confirmation.body.match(/https?:\/\/\S+track\.html#t=[A-Za-z0-9_-]{43}/)?.[0];
      assert.ok(url, confirmation.body);
      assert.equal(new URL(url).search, "", "token is never in the query string");
      assert.equal(await urlOf(A.owner, jobA), url, "the same job always yields the same link");
      assert.equal((await admin.query("SELECT count(*)::int n FROM notifications WHERE position($1 in body)>0 OR position($1 in subject)>0", [tokenOf(url)])).rows[0].n, 0);
      const r = await publicRead(tokenOf(url), true);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get("cache-control"), "no-store");
      assert.equal(r.headers.get("referrer-policy"), "no-referrer");
      const view = await r.json();
      assert.deepEqual(Object.keys(view).sort(), ["duration_min", "expires_at", "reference", "services", "start_at", "state", "technician_assigned", "tenant_name", "timezone"]);
      assert.deepEqual([view.state, view.services, view.technician_assigned], ["CONFIRMED", ["ล้างแอร์"], true]);
      const text = JSON.stringify(view);
      for (const secret of ["คุณลับ", "0899999999", "secret-customer", "99/9", "บ้านลับ", "123400", "1234", A.tech.user_id, A.customer.id, jobA.id, A.owner.tenant_id])
        assert.ok(!text.includes(secret), `projection leaks ${secret}`);
      assert.equal(view.reference, jobA.id.replaceAll("-", "").slice(0, 8).toUpperCase());
    });

    await t.test("status follows the job; the link grants no mutation and no other read", async () => {
      const token = tokenOf(await urlOf(A.owner, jobA));
      await ok("POST", `/api/jobs/${jobA.id}/transition`, { action: "accept_assignment" }, A.tech);
      h.setTime(new Date(new Date(jobA.start_at).getTime() - 3600e3));
      try {
        await ok("POST", `/api/jobs/${jobA.id}/transition`, { action: "travel" }, A.tech);
      } finally {
        h.setTime(null);
      }
      assert.equal((await publicRead(token)).data.state, "EN_ROUTE");
      for (const [method, path] of [["POST", `/api/jobs/${jobA.id}/transition`], ["GET", `/api/jobs/${jobA.id}`], ["GET", "/api/jobs"]]) {
        const r = await h.request(method, path, method === "POST" ? { action: "cancel", reason: "x", token } : undefined, { cookie: `token=${token}` });
        assert.equal(r.status, 401, `${method} ${path}`);
      }
      assert.equal((await fetch(`${origin()}/api/public/tracking`)).status, 404, "GET is not served");
      assert.equal((await h.request("POST", "/api/public/tracking", { token: "x" })).status, 404);
    });

    await t.test("tokens are bound to one job and tenant; guessing and tampering fail identically and are throttled", async () => {
      const tokenA = tokenOf(await urlOf(A.owner, jobA)), tokenB = tokenOf(await urlOf(B.owner, jobB));
      assert.notEqual(tokenA, tokenB);
      assert.equal((await publicRead(tokenB)).data.tenant_name, "Synthetic tenant trkb");
      assert.equal((await publicRead(tokenA)).data.tenant_name, "Synthetic tenant trka");
      assert.equal((await h.request("GET", `/api/jobs/${jobB.id}/ticket`, undefined, A.owner)).status, 404, "no ticket across tenants");
      await admin.query("DELETE FROM auth_limits");
      const flipped = tokenA.slice(0, -1) + (tokenA.endsWith("A") ? "B" : "A");
      const misses = [flipped, crypto.randomBytes(32).toString("base64url"), "short", "", "A".repeat(43)];
      const answers = [];
      for (const m of misses) answers.push(JSON.stringify(await publicRead(m)));
      assert.equal(new Set(answers).size, 1, "all failures look the same");
      assert.equal(JSON.parse(answers[0]).status, 404);
      for (let i = 0; i < 20; i++) await publicRead(crypto.randomBytes(32).toString("base64url"));
      assert.equal((await publicRead(crypto.randomBytes(32).toString("base64url"))).status, 429, "enumeration is throttled");
      await admin.query("DELETE FROM auth_limits");
      assert.equal((await publicRead(tokenA)).status, 200, "a valid token still works after the window resets");
      const stored = (await admin.query("SELECT token_hash FROM tracking_links WHERE job_id=$1", [jobA.id])).rows[0].token_hash;
      assert.notEqual(stored, tokenA);
      assert.equal(stored, crypto.createHash("sha256").update(tokenA).digest("hex"), "only the hash is stored");
      const direct = await h.tenantTx(B.owner, (c) => c.query("SELECT count(*)::int n FROM tracking_links WHERE job_id=$1", [jobA.id]));
      assert.equal(direct.rows[0].n, 0, "RLS hides other tenants' links");
      assert.equal((await h.tenantTx(B.owner, (c) => c.query("SELECT public.tracking_view($1) AS v", ["x"]))).rows[0].v, null);
    });

    await t.test("revocation is permanent until staff explicitly issue a new link; the old token never revives", async () => {
      const job = await A.book();
      const first = await urlOf(A.owner, job);
      assert.equal((await h.request("POST", `/api/jobs/${job.id}/tracking-link`, { action: "revoke" }, A.login, { "Idempotency-Key": randomUUID() })).status, 403);
      await ok("POST", `/api/jobs/${job.id}/tracking-link`, { action: "revoke" }, A.owner);
      assert.equal((await publicRead(tokenOf(first))).status, 404);
      await ok("POST", `/api/jobs/${job.id}/assign`, { technician_id: A.tech.user_id }, A.owner).catch(() => {});
      await ok("POST", `/api/jobs/${job.id}/transition`, { action: "cancel", reason: "ทดสอบ" }, A.owner);
      const ticket = await ok("GET", `/api/jobs/${job.id}/ticket`, undefined, A.owner, 200);
      assert.equal(ticket.tracking_url, null, "later events do not resurrect a revoked link");
      const issued = (await ok("POST", `/api/jobs/${job.id}/tracking-link`, { action: "issue" }, A.owner)).tracking_url;
      assert.notEqual(tokenOf(issued), tokenOf(first));
      assert.equal((await publicRead(tokenOf(issued))).data.state, "CANCELLED");
      assert.equal((await publicRead(tokenOf(first))).status, 404);
      const events = (await admin.query("SELECT action FROM audit_log WHERE entity_id=$1 AND action LIKE 'tracking.%' ORDER BY created_at", [job.id])).rows.map((r) => r.action);
      assert.deepEqual(events, ["tracking.link_revoked", "tracking.link_issued"]);
    });

    await t.test("delivery resolves only the job reference and migration 053 invalidates archived bearer links", async () => {
      const { registerAdapter, unregisterAdapter } = require("../../server/notify/providers");
      const { deliverDue } = require("../../server/notify");
      const field = "FF_NOTIFY_" + A.owner.tenant_id.replaceAll("-", "").toUpperCase() + "_EMAIL_FIXTURE";
      process.env[field] = crypto.randomBytes(32).toString("hex");
      const sent = [];
      registerAdapter("EMAIL", { name: "local-tracking-fixture", async send({ notification }) {
        sent.push(notification); return { providerRef: notification.id };
      } });
      try {
        const setting = await ok("PATCH", "/api/notification-channels/EMAIL", { enabled: true, mode: "provider", secret_ref: "FIXTURE" }, A.owner, 200);
        assert.equal(setting.state, "ready");
        const job = await A.book();
        const link = await urlOf(A.login, job);
        const bearer = tokenOf(link);
        await deliverDue(h.db);
        assert.ok(sent.some(n => n.entity_id === job.id && n.body.includes(link)));
        assert.equal((await admin.query("SELECT count(*)::int n FROM notifications WHERE strpos(body,$1)>0", [bearer])).rows[0].n, 0);
        const id = sent.find(n => n.entity_id === job.id).id;
        const fs = require("node:fs");
        await admin.query("BEGIN");
        try {
          await admin.query(fs.readFileSync("migrations/rollback/053_security_boundaries.down.sql", "utf8"));
          await admin.query("ALTER TABLE notifications DISABLE TRIGGER notifications_guard");
          await admin.query("UPDATE notifications SET body=$2 WHERE id=$1", [id, link]);
          await admin.query("ALTER TABLE notifications ENABLE TRIGGER notifications_guard");
          await admin.query("INSERT INTO notification_sandbox(tenant_id,notification_id,channel,subject,body) VALUES($1,$2,'EMAIL',$3,$3)", [A.owner.tenant_id, id, link]);
          await admin.query(fs.readFileSync("migrations/053_security_boundaries.sql", "utf8"));
          assert.equal((await admin.query("SELECT revoked_at IS NOT NULL AS revoked FROM tracking_links WHERE token_hash=$1", [crypto.createHash("sha256").update(bearer).digest("hex")])).rows[0].revoked, true);
          for (const table of ["notifications", "notification_sandbox"]) {
            assert.equal((await admin.query("SELECT count(*)::int n FROM " + table + " WHERE strpos(body,$1)>0 OR strpos(subject,$1)>0", [bearer])).rows[0].n, 0);
          }
        } finally { await admin.query("ROLLBACK"); }
      } finally {
        unregisterAdapter("EMAIL");
        delete process.env[field];
      }
    });

    await t.test("links expire, ticket access follows ownership, and the feature is off without a key", async () => {
      const job = await A.book();
      const token = tokenOf(await urlOf(A.login, job));
      assert.equal((await publicRead(token)).status, 200);
      await admin.query("UPDATE tracking_links SET created_at=now()-interval '2 days',expires_at=now()-interval '1 second' WHERE job_id=$1", [job.id]);
      assert.equal((await publicRead(token)).status, 404, "expired");
      assert.equal((await ok("GET", `/api/jobs/${job.id}/ticket`, undefined, A.login, 200)).tracking_url, null);
      const other = await h.invite(A.owner, "customer", "trka-c2");
      assert.equal((await h.request("GET", `/api/jobs/${job.id}/ticket`, undefined, other)).status, 404, "another customer cannot read the ticket");
      assert.equal((await h.request("GET", `/api/jobs/${job.id}/ticket`, undefined, A.tech)).status, 403, "technicians have no ticket access");
      const live = tokenOf(await urlOf(A.owner, jobA));
      delete process.env.TRACKING_LINK_KEY;
      assert.equal((await publicRead(live)).status, 404, "disabled without the key");
      const off = await ok("GET", `/api/jobs/${jobA.id}/ticket`, undefined, A.owner, 200);
      assert.deepEqual([off.tracking_url, off.tracking_enabled], [null, false]);
    });
  } finally {
    if (originalKey === undefined) delete process.env.TRACKING_LINK_KEY;
    else process.env.TRACKING_LINK_KEY = originalKey;
    await h.close();
    await admin.end();
  }
});
