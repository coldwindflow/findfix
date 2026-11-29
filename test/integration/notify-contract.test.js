"use strict";
// M03 Phase A: provider integration boundary contract tests against a loopback synthetic gateway (no external network),
// and the consent rule for service reminders. No real message is ever sent.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");
const notify = require("../../server/notify");
const { channelState, registerAdapter, unregisterAdapter } = require("../../server/notify/providers");
const { createHttpGatewayAdapter, validEndpoint } = require("../../server/notify/adapters/http-gateway");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const SECRET = "synthetic-secret-" + randomUUID();
// Loopback stub implementing the documented gateway contract; mode switches simulate provider behaviours.
function stub() {
  const seen = [], state = { mode: "ok" };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ headers: req.headers, body: body ? JSON.parse(body) : null });
      if (state.mode === "hang") return; // never answers: client timeout
      if (state.mode === "redirect") { res.writeHead(302, { Location: "http://127.0.0.1:1/elsewhere" }); return res.end(); }
      if (state.mode === "unavailable") { res.writeHead(503); return res.end("{}"); }
      if (state.mode === "rejected") { res.writeHead(400); return res.end("{}"); }
      if (state.mode === "badjson") { res.writeHead(200, { "Content-Type": "application/json" }); return res.end("not json"); }
      if (req.headers.authorization !== `Bearer ${SECRET}`) { res.writeHead(401); return res.end("{}"); }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "prov-" + req.headers["idempotency-key"] }));
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, seen, state, url: `http://127.0.0.1:${server.address().port}/send`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) })));
}
const notification = (extra = {}) => ({ id: randomUUID(), address: "somchai@example.test", subject: "หัวข้อ", body: "ข้อความทดสอบ", ...extra });

// Reusable contract any provider adapter must satisfy.
async function adapterContract(makeAdapter, control) {
  const n = notification();
  const ok = await makeAdapter().send({ secret: SECRET, config: {}, notification: n });
  assert.equal(typeof ok.providerRef, "string");
  assert.ok(ok.providerRef.length > 0);
  for (const [mode, permanent] of [["unavailable", false], ["rejected", true], ["badjson", false], ["redirect", false]]) {
    control.mode(mode);
    const error = await makeAdapter().send({ secret: SECRET, config: {}, notification: notification() }).then(() => null, (e) => e);
    assert.ok(error, `${mode} must throw`);
    assert.equal(error.permanent, permanent, `${mode}: permanent=${permanent}`);
    for (const leak of [SECRET, "somchai@example.test", "ข้อความทดสอบ"]) assert.ok(!String(error.message + error.stack).includes(leak), `${mode}: error leaks ${leak}`);
  }
  control.mode("ok");
}

test("gateway adapter satisfies the provider contract against a loopback stub", async () => {
  const s = await stub();
  try {
    const adapter = () => createHttpGatewayAdapter({ channel: "EMAIL", endpoint: s.url, timeoutMs: 300 });
    await adapterContract(adapter, { mode: (m) => (s.state.mode = m) });
    const sent = s.seen.find((r) => r.headers.authorization === `Bearer ${SECRET}`);
    assert.deepEqual(Object.keys(sent.body).sort(), ["body", "channel", "reference", "subject", "to"]);
    assert.equal(sent.headers["idempotency-key"], sent.body.reference, "the notification id is the idempotency key");
    s.state.mode = "hang";
    const started = Date.now();
    const error = await adapter().send({ secret: SECRET, config: {}, notification: notification() }).then(() => null, (e) => e);
    assert.deepEqual([error.code, error.permanent], ["PROVIDER_UNAVAILABLE", false], "a hung provider is a retriable timeout");
    assert.ok(Date.now() - started < 2500);
  } finally {
    await s.close();
  }
});
test("a registered synthetic in-memory adapter satisfies the same contract", async () => {
  const calls = [];
  const synthetic = { name: "synthetic", channel: "SMS", async send({ notification: n }) { calls.push(n.id); return { providerRef: "mem-" + n.id }; } };
  registerAdapter("SMS", synthetic);
  try {
    assert.equal(channelState("SMS", { enabled: true, mode: "provider" }, { FINDFIX_SMS_API_KEY: "x" }), "ready");
    const tenant = "12345678-0000-4000-8000-000000000001";
    const setting = { enabled: true, mode: "provider", secret_ref: "TEXT", tenant_id: tenant };
    const env = { FF_NOTIFY_12345678000040008000000000000001_SMS_TEXT: "fixture" };
    assert.equal(channelState("SMS", setting, env), "ready");
    assert.equal(channelState("SMS", { ...setting, tenant_id: "12345678-0000-4000-8000-000000000002" }, env), "not_configured");
    assert.equal(channelState("SMS", { enabled: true, mode: "provider" }, {}), "not_configured", "credentials are still required");
  } finally {
    unregisterAdapter("SMS");
  }
  assert.equal(channelState("SMS", { enabled: true, mode: "provider" }, { FINDFIX_SMS_API_KEY: "x" }), "provider_not_implemented");
});
test("endpoints: https only; plain http only for loopback outside production; no credentials in URLs", () => {
  for (const [url, env, expected] of [
    ["https://gateway.example/send", {}, true], ["http://127.0.0.1:9/send", {}, true], ["http://localhost/send", { NODE_ENV: "test" }, true],
    ["http://127.0.0.1:9/send", { NODE_ENV: "production" }, false], ["http://gateway.example/send", {}, false], ["http://169.254.169.254/x", {}, false],
    ["https://user:pw@gateway.example/", {}, false], ["ftp://x/y", {}, false], ["not a url", {}, false], ["file:///etc/passwd", {}, false],
  ]) assert.equal(validEndpoint(url, env), expected, `${url} ${JSON.stringify(env)}`);
  assert.equal(channelState("EMAIL", { enabled: true, mode: "sandbox" }, { NODE_ENV: "production" }), "not_configured", "the sandbox is refused in production");
  assert.equal(channelState("EMAIL", { enabled: true, mode: "provider" }, { FINDFIX_EMAIL_API_KEY: "k", FINDFIX_EMAIL_GATEWAY_URL: "https://gw.example/send" }), "provider_not_implemented", "a URL alone is not enough: the operator must confirm the provider");
  assert.equal(channelState("EMAIL", { enabled: true, mode: "provider" }, { FINDFIX_EMAIL_API_KEY: "k", FINDFIX_EMAIL_GATEWAY_URL: "https://gw.example/send", FINDFIX_EMAIL_PROVIDER_CONFIRMED: "true" }), "ready");
});

test("end to end: gateway delivery states, retries, secrecy and the reminder consent rule", async (t) => {
  const s = await stub();
  const saved = { ...process.env };
  Object.assign(process.env, { FINDFIX_EMAIL_GATEWAY_URL: s.url, FINDFIX_EMAIL_PROVIDER_CONFIRMED: "true", FINDFIX_EMAIL_API_KEY: SECRET, FINDFIX_GATEWAY_TIMEOUT_MS: "300" });
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, ses) => h.request(m, p, b, ses, { "Idempotency-Key": randomUUID() });
  const ok = async (m, p, b, ses, status = 201) => {
    const r = await req(m, p, b, ses);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  try {
    await admin.query("DELETE FROM auth_limits");
    const owner = await h.register("ncon");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await ok("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
    const tech = await h.invite(owner, "technician", "nt");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
    const login = await h.invite(owner, "customer", "nc");
    const customer = await ok("POST", "/api/customers", { user_id: login.user_id, name: "คุณสมชาย", phone: "0811111111", email: "somchai@example.test" }, owner);
    const site = await ok("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: customer.id }, owner);
    const items = [{ service_id: svc.id, quantity: 1 }];
    let offset = 3;
    const book = async () => {
      const date = day(offset++);
      const quote = await ok("POST", "/api/availability", { date, items }, owner);
      return ok("POST", "/api/jobs", { date, minute: 600, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: quote.quote_fingerprint, technician_id: tech.user_id }, owner);
    };
    const row = async (jobId, channel = "EMAIL") => (await admin.query("SELECT * FROM notifications WHERE entity_id=$1 AND channel=$2 AND event_type='booking.confirmation'", [jobId, channel])).rows[0];

    await t.test("a confirmed gateway delivers: state sent (never delivered), provider reference, idempotency key", async () => {
      await ok("PATCH", "/api/notification-channels/EMAIL", { enabled: true }, owner, 200);
      assert.equal((await ok("GET", "/api/notification-channels", undefined, owner, 200)).find((c) => c.channel === "EMAIL").state, "ready");
      const job = await book();
      await notify.deliverDue(h.db);
      const n = await row(job.id);
      assert.deepEqual([n.status, n.provider, n.delivered_at, n.provider_ref], ["sent", "http-gateway-email", null, "prov-" + n.id]);
      const hit = s.seen.filter((r) => r.body?.reference === n.id);
      assert.equal(hit.length, 1);
      assert.equal(hit[0].body.to, "somchai@example.test");
      await notify.deliverDue(h.db);
      assert.equal(s.seen.filter((r) => r.body?.reference === n.id).length, 1, "a second sweep never resends");
    });

    await t.test("provider failures: unavailable retries with backoff, rejection fails permanently, evidence is kept", async () => {
      s.state.mode = "unavailable";
      const job = await book();
      await notify.deliverDue(h.db);
      let n = await row(job.id);
      assert.deepEqual([n.status, n.attempts, n.status_reason], ["queued", 1, "PROVIDER_UNAVAILABLE"]);
      assert.ok(new Date(n.next_attempt_at) > new Date());
      s.state.mode = "rejected";
      await admin.query("UPDATE notifications SET next_attempt_at=now() WHERE id=$1", [n.id]);
      await notify.deliverDue(h.db);
      n = await row(job.id);
      assert.deepEqual([n.status, n.status_reason, n.sent_at], ["failed", "PROVIDER_REJECTED", null]);
      const attempts = (await admin.query("SELECT outcome,error_code FROM notification_attempts WHERE notification_id=$1 ORDER BY attempt_no", [n.id])).rows;
      assert.deepEqual(attempts, [{ outcome: "failed", error_code: "PROVIDER_UNAVAILABLE" }, { outcome: "failed", error_code: "PROVIDER_REJECTED" }]);
      s.state.mode = "ok";
    });

    await t.test("the secret never reaches the database, audit trail, settings API or errors", async () => {
      const tables = ["notifications", "notification_attempts", "notification_channel_settings", "audit_log", "outbox", "notification_sandbox"];
      for (const table of tables) assert.equal((await admin.query(`SELECT count(*)::int n FROM ${table} t WHERE t::text LIKE $1`, [`%${SECRET}%`])).rows[0].n, 0, table);
      assert.ok(!JSON.stringify(await ok("GET", "/api/notification-channels", undefined, owner, 200)).includes(SECRET));
    });

    await t.test("service reminders are not transactional: external delivery needs the customer's recorded consent", async () => {
      // Fixture: no real schedule exists here, so the schedule-staleness check is switched off to test the consent rule alone.
      const plan = async () => { await planRaw(); await admin.query("UPDATE notifications SET requires_current=false WHERE event_type='service.reminder' AND customer_id=$1 AND status='queued'", [customer.id]); };
      const planRaw = () => h.tenantTx(owner, (c) => notify.enqueue(c, { tenant_id: owner.tenant_id }, {
        type: "service.reminder", entityId: randomUUID(), key: "reminder-" + randomUUID(),
        job: { id: randomUUID(), customer_id: customer.id, customer_user: login.user_id, email: "somchai@example.test", phone: "0811111111", technician_id: null },
        vars: { customer_name: "คุณสมชาย", tenant_name: "T", service: "ล้างแอร์", due_date: "1 ม.ค.", tracking_url: "" },
      }));
      const rows = async () => (await admin.query("SELECT channel,status,status_reason,classification,legal_basis FROM notifications WHERE event_type='service.reminder' AND customer_id=$1 ORDER BY created_at,channel", [customer.id])).rows;
      await plan();
      await notify.deliverDue(h.db);
      assert.deepEqual((await rows()).map((r) => [r.channel, r.status, r.status_reason, r.classification, r.legal_basis]), [["EMAIL", "suppressed", "REMINDER_CONSENT_REQUIRED", "service_reminder", "consent"], ["IN_APP", "delivered", null, "service_reminder", "consent"]]);
      assert.equal(s.seen.filter((r) => r.body?.subject?.includes("ถึงเวลาบริการ")).length, 0, "nothing was sent to the gateway");
      await ok("PUT", `/api/customers/${customer.id}/contact-preferences`, { channel: "EMAIL", reminders_allowed: true }, owner, 200);
      await plan();
      await notify.deliverDue(h.db);
      assert.ok((await rows()).some((r) => r.channel === "EMAIL" && r.status === "sent"), "consent recorded: the reminder goes out");
      const pref = (await admin.query("SELECT reminders_allowed,reminders_source,reminders_at FROM contact_preferences WHERE customer_id=$1 AND channel='EMAIL'", [customer.id])).rows[0];
      assert.deepEqual([pref.reminders_allowed, pref.reminders_source, !!pref.reminders_at], [true, "staff:owner", true], "consent records who and when");
      await ok("PUT", `/api/customers/${customer.id}/contact-preferences`, { channel: "EMAIL", withdrawn: true }, owner, 200);
      await plan();
      await notify.deliverDue(h.db);
      assert.equal((await rows()).filter((r) => r.channel === "EMAIL" && r.status === "suppressed").length, 2, "withdrawal wins over earlier consent");
      const own = await h.request("PUT", "/api/contact-preferences", { channel: "SMS", reminders_allowed: true }, login, { "Idempotency-Key": randomUUID() });
      assert.equal(own.status, 200);
      assert.equal(own.data.reminders_allowed, true);
      assert.equal((await h.request("PUT", "/api/contact-preferences", { channel: "SMS", reminders_allowed: "yes" }, login, { "Idempotency-Key": randomUUID() })).status, 400);
    });
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    await h.close();
    await admin.end();
    await s.close();
  }
});
