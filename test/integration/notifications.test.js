"use strict";
// M02 Phase B: shared notification infrastructure on a real PostgreSQL database with synthetic data. No external message is ever sent.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");
const { deliverDue, planFor } = require("../../server/notify");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("notifications: transactional planning, send-time eligibility, honest delivery states, retries, isolation", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID() });
  const ok = async (m, p, b, s, status = 201) => {
    const r = await req(m, p, b, s);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const rows = async (where = "true", args = []) => (await admin.query(`SELECT * FROM notifications WHERE ${where} ORDER BY created_at,channel`, args)).rows;
  try {
    await admin.query("DELETE FROM auth_limits");
    const owner = await h.register("notify");
    const other = await h.register("notify2");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await ok("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
    const tech = await h.invite(owner, "technician", "n1");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
    const dispatcher = await h.invite(owner, "dispatcher", "nd");
    const login = await h.invite(owner, "customer", "nc");
    const customer = await ok("POST", "/api/customers", { user_id: login.user_id, name: "คุณสมชาย", phone: "0800000000", email: "somchai@example.test" }, owner);
    const site = await ok("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: customer.id }, owner);
    const items = [{ service_id: svc.id, quantity: 1 }];
    let offset = 3;
    const book = async (extra = {}) => {
      const date = day(offset++);
      const quote = await ok("POST", "/api/availability", { date, items }, owner);
      return ok("POST", "/api/jobs", { date, minute: 600, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: quote.quote_fingerprint, technician_id: tech.user_id, ...extra }, owner);
    };

    await t.test("business change plans in-app notifications in the same transaction; the worker delivers them with evidence", async () => {
      const job = await book();
      const planned = await rows("entity_id=$1", [job.id]);
      assert.deepEqual(planned.map((r) => `${r.event_type}:${r.channel}:${r.status}`).sort(), ["appointment.reminder:IN_APP:queued", "booking.confirmation:IN_APP:queued", "job.assigned_technician:IN_APP:queued"]);
      assert.ok(planned.every((r) => r.classification === "transactional" && r.legal_basis && r.purpose));
      assert.match(planned.find((r) => r.event_type === "booking.confirmation").body, /ล้างแอร์/);
      const before = await rows("entity_id=$1 AND status='delivered'", [job.id]);
      assert.equal(before.length, 0, "nothing is delivered before the worker runs");
      const counts = await deliverDue(h.db);
      assert.ok(counts.delivered >= 2, JSON.stringify(counts)); // the sweep covers every tenant in the shared test database
      const after = await rows("entity_id=$1", [job.id]);
      const confirmation = after.find((r) => r.event_type === "booking.confirmation");
      assert.equal(confirmation.status, "delivered");
      assert.equal(confirmation.provider, "in-app");
      assert.ok(confirmation.sent_at && confirmation.delivered_at);
      const reminder = after.find((r) => r.event_type === "appointment.reminder");
      assert.equal(reminder.status, "queued", "the reminder waits for its scheduled time");
      assert.ok(new Date(reminder.next_attempt_at) > new Date(Date.now() + 20 * 3600e3));
      const attempts = (await admin.query("SELECT outcome,provider FROM notification_attempts WHERE notification_id=$1", [confirmation.id])).rows;
      assert.deepEqual(attempts, [{ outcome: "delivered", provider: "in-app" }]);
      assert.deepEqual(await deliverDue(h.db), {}, "a second sweep sends nothing again");
      await h.tenantTx(owner, (c) => planFor(c, { tenant_id: owner.tenant_id }, "booking.created", job.id));
      assert.equal((await rows("entity_id=$1 AND event_type='booking.confirmation'", [job.id])).length, 1, "replanning the same event is idempotent");
    });

    await t.test("inbox: each user sees only their own messages and can only mark their own as read", async () => {
      const mine = await ok("GET", "/api/notifications", undefined, login, 200);
      assert.ok(mine.length >= 1 && mine.every((n) => n.channel === "IN_APP"));
      assert.ok(mine.some((n) => n.event_type === "booking.confirmation" && n.status === "delivered"));
      assert.ok(!mine.some((n) => n.event_type === "job.assigned_technician"));
      const techInbox = await ok("GET", "/api/notifications", undefined, tech, 200);
      assert.deepEqual([...new Set(techInbox.map((n) => n.event_type))], ["job.assigned_technician"]);
      assert.equal((await h.request("GET", "/api/notifications?scope=tenant", undefined, login)).status, 403);
      const queue = await ok("GET", "/api/notifications?scope=tenant", undefined, dispatcher, 200);
      assert.ok(queue.length >= 3);
      const target = mine.find((n) => n.status === "delivered" && !n.read_at);
      assert.equal((await h.request("POST", `/api/notifications/${target.id}/read`, {}, tech)).status, 404, "another user cannot mark it");
      await ok("POST", `/api/notifications/${target.id}/read`, {}, login);
      assert.ok((await rows("id=$1", [target.id]))[0].read_at);
      assert.equal((await ok("GET", "/api/notifications/" + target.id + "/attempts", undefined, owner, 200)).length, 1);
    });

    await t.test("a customer request notifies the customer and the shop's staff despite inbox-only read access; the shop's acceptance notifies the customer and the technician", async () => {
      const date = day(offset++);
      const quote = await ok("POST", "/api/availability", { date, items }, login);
      const job = await ok("POST", "/api/jobs", { date, minute: 600, site_id: site.id, items, quote_fingerprint: quote.quote_fingerprint }, login);
      assert.equal(job.state, "REQUESTED");
      let events = (await rows("entity_id=$1", [job.id])).map((r) => r.event_type);
      assert.ok(events.includes("booking.requested") && events.includes("booking.request_staff") && !events.includes("job.assigned_technician"), events.join());
      await ok("POST", `/api/jobs/${job.id}/request/accept`, {}, owner);
      events = (await rows("entity_id=$1", [job.id])).map((r) => r.event_type);
      assert.ok(events.includes("booking.request_accepted") && events.includes("job.assigned_technician"), events.join());
    });

    await t.test("an enabled but unconfigured external channel is recorded inactive and never reported as sent", async () => {
      assert.deepEqual((await ok("GET", "/api/notification-channels", undefined, owner, 200)).map((c) => `${c.channel}:${c.state}`), ["IN_APP:ready", "EMAIL:disabled", "SMS:disabled", "LINE:disabled", "PUSH:disabled"]);
      assert.equal((await h.request("PATCH", "/api/notification-channels/EMAIL", { enabled: true }, dispatcher)).status, 403);
      await ok("PATCH", "/api/notification-channels/EMAIL", { enabled: true }, owner, 200);
      assert.equal((await ok("GET", "/api/notification-channels", undefined, owner, 200)).find((c) => c.channel === "EMAIL").state, "not_configured");
      const job = await book();
      const email = (await rows("entity_id=$1 AND channel='EMAIL' AND event_type='booking.confirmation'", [job.id]))[0];
      assert.deepEqual([email.status, email.status_reason], ["inactive", "CHANNEL_NOT_CONFIGURED"]);
      await deliverDue(h.db);
      assert.equal((await rows("tenant_id=$1 AND channel='EMAIL' AND status IN ('sent','delivered')", [owner.tenant_id])).length, 0);
      assert.equal((await admin.query("SELECT count(*)::int n FROM notification_sandbox WHERE tenant_id=$1", [owner.tenant_id])).rows[0].n, 0);
      for (const bad of [{ enabled: true, mode: "sandbox", secret_ref: "lower" }, { enabled: "yes" }, { enabled: true, mode: "live" }])
        assert.equal((await h.request("PATCH", "/api/notification-channels/EMAIL", bad, owner)).status, 400);
    });

    await t.test("sandbox mode captures locally and reports sent (never delivered); sending is idempotent", async () => {
      await ok("PATCH", "/api/notification-channels/EMAIL", { enabled: true, mode: "sandbox" }, owner, 200);
      await ok("PATCH", "/api/notification-channels/SMS", { enabled: true, mode: "sandbox" }, owner, 200);
      const job = await book();
      const external = await rows("entity_id=$1 AND channel<>'IN_APP' AND event_type='booking.confirmation'", [job.id]);
      assert.deepEqual(external.map((r) => `${r.channel}:${r.status}`), ["EMAIL:queued", "SMS:queued"]);
      await deliverDue(h.db);
      await deliverDue(h.db);
      const sent = await rows("entity_id=$1 AND channel<>'IN_APP' AND event_type='booking.confirmation'", [job.id]);
      assert.deepEqual(sent.map((r) => [r.status, r.provider, r.status_reason, r.delivered_at]), [["sent", "local-sandbox", "CAPTURED_LOCALLY", null], ["sent", "local-sandbox", "CAPTURED_LOCALLY", null]]);
      const captured = (await admin.query("SELECT channel,address FROM notification_sandbox WHERE notification_id = ANY($1) ORDER BY channel", [sent.map((r) => r.id)])).rows;
      assert.deepEqual(captured, [{ channel: "EMAIL", address: "somchai@example.test" }, { channel: "SMS", address: "0800000000" }]);
      assert.equal((await admin.query("SELECT count(*)::int n FROM notification_attempts WHERE notification_id = ANY($1)", [sent.map((r) => r.id)])).rows[0].n, 2);
    });

    await t.test("eligibility is rechecked at send time: withdrawal, opt-out, no address and promotional messages are suppressed", async () => {
      const job = await book();
      await ok("PUT", `/api/customers/${customer.id}/contact-preferences`, { channel: "EMAIL", withdrawn: true }, owner, 200);
      await ok("PUT", `/api/customers/${customer.id}/contact-preferences`, { channel: "SMS", transactional_allowed: false }, dispatcher, 200);
      await deliverDue(h.db);
      const result = await rows("entity_id=$1 AND channel<>'IN_APP' AND event_type='booking.confirmation'", [job.id]);
      assert.deepEqual(result.map((r) => [r.channel, r.status, r.status_reason]), [["EMAIL", "suppressed", "RECIPIENT_WITHDRAWN"], ["SMS", "suppressed", "CHANNEL_OPT_OUT"]]);
      assert.ok(result.every((r) => !r.sent_at));
      const promo = (await admin.query(
        `INSERT INTO notifications(tenant_id,event_type,recipient_kind,customer_id,user_id,channel,classification,purpose,legal_basis,body,status,idempotency_key) VALUES($1,'promo.test','customer',$2,$3,'IN_APP','promotional','marketing','consent','synthetic promo','queued','promo-test-key-1') RETURNING id`,
        [owner.tenant_id, customer.id, login.user_id],
      )).rows[0].id;
      await deliverDue(h.db);
      assert.deepEqual((await rows("id=$1", [promo])).map((r) => [r.status, r.status_reason]), [["suppressed", "PROMOTIONAL_INACTIVE"]]);
      const own = await h.request("PUT", "/api/contact-preferences", { channel: "EMAIL", withdrawn: false, transactional_allowed: true }, login, { "Idempotency-Key": randomUUID() });
      assert.equal(own.status, 200, JSON.stringify(own.data));
      assert.equal(own.data.withdrawn_at, null);
      assert.equal((await ok("GET", "/api/contact-preferences", undefined, login, 200)).find((p) => p.channel === "EMAIL").withdrawn_at, null);
      assert.equal((await h.request("GET", `/api/customers/${customer.id}/contact-preferences`, undefined, login)).status, 403);
      await ok("PUT", `/api/customers/${customer.id}/contact-preferences`, { channel: "SMS", transactional_allowed: true }, owner, 200);
    });

    await t.test("provider failures retry with backoff, keep evidence and end as failed after the maximum attempts", async () => {
      const job = await book();
      await admin.query("REVOKE INSERT ON notification_sandbox FROM findfix_app");
      try {
        const email = () => admin.query("SELECT id,status,attempts FROM notifications WHERE entity_id=$1 AND channel='EMAIL' AND event_type='booking.confirmation'", [job.id]).then((r) => r.rows[0]);
        for (let i = 1; i <= 5; i++) {
          await admin.query("UPDATE notifications SET next_attempt_at=now() WHERE entity_id=$1 AND channel='EMAIL' AND status='queued'", [job.id]);
          await deliverDue(h.db);
          const n = await email();
          assert.deepEqual([n.attempts, n.status], i < 5 ? [i, "queued"] : [5, "failed"], `attempt ${i}`);
          if (i < 5) assert.ok((await admin.query("SELECT next_attempt_at>now() later FROM notifications WHERE id=$1", [n.id])).rows[0].later, "backoff");
        }
        const n = await email();
        assert.equal((await admin.query("SELECT count(*)::int n FROM notification_attempts WHERE notification_id=$1 AND outcome='failed' AND error_code='42501'", [n.id])).rows[0].n, 5);
        assert.equal((await rows("id=$1", [n.id]))[0].sent_at, null);
      } finally {
        await admin.query("GRANT INSERT ON notification_sandbox TO findfix_app");
      }
    });

    await t.test("reminders follow the job: reschedule or cancellation cancels stale ones; stale ones are never sent", async () => {
      const job = await book();
      const reminder = () => rows("entity_id=$1 AND event_type='appointment.reminder' AND channel='IN_APP'", [job.id]).then((r) => r.map((x) => x.status));
      assert.deepEqual(await reminder(), ["queued"]);
      await admin.query("UPDATE notifications SET next_attempt_at=now() WHERE entity_id=$1 AND event_type='appointment.reminder'", [job.id]);
      await admin.query("UPDATE jobs SET start_at=start_at+interval '1 day' WHERE id=$1", [job.id]);
      await deliverDue(h.db);
      assert.deepEqual(await reminder(), ["cancelled"], "time changed behind the reminder's back");
      const second = await book();
      await ok("POST", `/api/jobs/${second.id}/transition`, { action: "cancel", reason: "ลูกค้ายกเลิก" }, owner);
      const events = (await rows("entity_id=$1", [second.id])).map((r) => `${r.event_type}:${r.status}`);
      assert.ok(events.includes("job.cancelled:queued") && events.includes("job.cancelled_technician:queued"), events.join());
      assert.ok(events.includes("appointment.reminder:cancelled"), events.join());
    });

    await t.test("templates: tenant override with validated variables; classification stays platform-defined; staff roles enforced", async () => {
      const templates = await ok("GET", "/api/notification-templates", undefined, owner, 200);
      const t0 = templates.find((x) => x.event_type === "booking.confirmation" && x.channel === "IN_APP");
      assert.deepEqual([t0.classification, t0.customized], ["transactional", false]);
      assert.equal((await h.request("PUT", "/api/notification-templates", { event_type: "booking.confirmation", channel: "IN_APP", subject: "x", body: "สวัสดี {{customer_name}} {{secret}}" }, owner, { "Idempotency-Key": randomUUID() })).data.error, "UNKNOWN_VARIABLE");
      assert.equal((await h.request("PUT", "/api/notification-templates", { event_type: "booking.confirmation", channel: "IN_APP", subject: "x", body: "x" }, dispatcher)).status, 403);
      await ok("PUT", "/api/notification-templates", { event_type: "booking.confirmation", channel: "IN_APP", subject: "จองแล้ว", body: "สวัสดี {{customer_name}} ขอบคุณที่จอง {{service}}" }, owner, 200);
      const job = await book();
      assert.equal((await rows("entity_id=$1 AND event_type='booking.confirmation' AND channel='IN_APP'", [job.id]))[0].body, "สวัสดี คุณสมชาย ขอบคุณที่จอง ล้างแอร์");
      await req("DELETE", "/api/notification-templates", { event_type: "booking.confirmation", channel: "IN_APP" }, owner);
      assert.equal((await ok("GET", "/api/notification-templates", undefined, owner, 200)).find((x) => x.event_type === "booking.confirmation" && x.channel === "IN_APP").customized, false);
    });

    await t.test("tenant isolation, immutable content and append-only evidence", async () => {
      const foreign = await h.tenantTx(other, (c) => c.query("SELECT (SELECT count(*) FROM notifications)::int n,(SELECT count(*) FROM notification_channel_settings)::int s,(SELECT count(*) FROM notification_attempts)::int a"));
      assert.deepEqual(foreign.rows[0], { n: 0, s: 0, a: 0 });
      assert.deepEqual((await ok("GET", "/api/notifications?scope=tenant", undefined, other, 200)), []);
      const any = (await rows("channel='IN_APP' AND status='delivered' AND user_id=$1", [login.user_id]))[0];
      for (const sql of ["UPDATE notifications SET body='tampered'", "UPDATE notifications SET address='x'"])
        await assert.rejects(h.tenantTx(login, (c) => c.query(sql + " WHERE id=$1", [any.id])), { code: "42501" }, sql);
      await assert.rejects(h.tenantTx(login, (c) => c.query("UPDATE notifications SET status='queued' WHERE id=$1", [any.id])), /NOTIFICATION_STATE_FINAL/);
      const queued = (await rows("status='queued' AND tenant_id=$1", [owner.tenant_id]))[0];
      await assert.rejects(h.tenantTx(owner, (c) => c.query("UPDATE notifications SET status='delivered',sent_at=now(),delivered_at=now(),provider='x' WHERE id=$1", [queued.id])), /NOTIFICATION_STATE_FORBIDDEN|NOTIFICATION_CONTENT/);
      await assert.rejects(admin.query("UPDATE notifications SET status='queued' WHERE id=$1", [any.id]), /NOTIFICATION_STATE_FINAL/, "terminal states are final even for the owner role");
      for (const sql of ["DELETE FROM notifications", "UPDATE notification_attempts SET outcome='sent'", "DELETE FROM notification_attempts", "UPDATE notification_sandbox SET body=''"])
        await assert.rejects(h.tenantTx(owner, (c) => c.query(sql)), { code: "42501" }, sql);
      await assert.rejects(h.tenantTx(owner, (c) => c.query("INSERT INTO notification_channel_settings(tenant_id,channel,enabled,secret_ref) VALUES(public.authenticated_tenant(),'LINE',true,'not a name')")), { code: "23514" });
    });
  } finally {
    await admin.query("GRANT INSERT ON notification_sandbox TO findfix_app").catch(() => {});
    await h.close();
    await admin.end();
  }
});
