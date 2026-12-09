"use strict";
// M02 Phase H: recurrence rules, schedules, reminders on the shared notification infrastructure, repeat bookings and quote follow-up.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");
const { deliverDue } = require("../../server/notify");

const photo = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTioAAAAASUVORK5CYII=";
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("retention: schedules, reminder planning/cancellation, repeat bookings (OWN) and quote follow-up", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID() });
  const ok = async (m, p, b, s, status = 201) => {
    const r = await req(m, p, b, s);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const sql = async (q, a = []) => (await admin.query(q, a)).rows;
  try {
    await admin.query("DELETE FROM auth_limits");
    const owner = await h.register("ret");
    const other = await h.register("ret2");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await ok("POST", "/api/services", { name: "ล้างแอร์", price_satang: 60000, first_min: 60, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
    const tech = await h.invite(owner, "technician", "rt");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
    const dispatcher = await h.invite(owner, "dispatcher", "rd");
    const accountant = await h.invite(owner, "accountant", "ra");
    const login = await h.invite(owner, "customer", "rc");
    const login2 = await h.invite(owner, "customer", "rc2");
    const customer = await ok("POST", "/api/customers", { user_id: login.user_id, name: "คุณสมชาย", phone: "0811111111" }, owner);
    const customer2 = await ok("POST", "/api/customers", { user_id: login2.user_id, name: "ลูกค้ารายอื่น" }, owner);
    const site = await ok("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: customer.id }, owner);
    const site2 = await ok("POST", "/api/sites", { name: "S2", address: "Synthetic", customer_id: customer2.id }, owner);
    const asset = await ok("POST", "/api/assets", { site_id: site.id, name: "แอร์ห้องนอน" }, owner);
    let offset = 3;
    const items = (assetId) => [{ service_id: svc.id, quantity: 1, ...(assetId ? { asset_id: assetId } : {}) }];
    const book = async (session = owner, extra = {}, customerId = customer.id, siteId = site.id, assetId = asset.id) => {
      const date = day(offset++), it = items(assetId);
      const quote = await ok("POST", "/api/availability", { date, items: it }, owner);
      return req("POST", "/api/jobs", { date, minute: 600, site_id: siteId, items: it, quote_fingerprint: quote.quote_fingerprint, ...(session === owner ? { customer_id: customerId, technician_id: tech.user_id } : {}), ...extra }, session);
    };
    const finish = async (job, customerSession = login) => {
      const step = (action, s) => ok("POST", `/api/jobs/${job.id}/transition`, { action }, s);
      await step("accept_assignment", tech);
      h.setTime(job.start_at);
      try {
        await step("travel", tech);
        await step("acknowledge_arrival", customerSession);
        await step("checkin", tech);
        await ok("POST", `/api/jobs/${job.id}/evidence`, { note: "เสร็จ", checklist: { safety: true, service: true, cleanup: true }, photo_base64: photo }, tech);
        await step("complete", tech);
        await step("approve", customerSession);
      } finally {
        h.setTime(null);
      }
    };
    const schedule = async () => (await sql("SELECT *,next_due_on::text d,last_service_on::text l FROM service_schedules WHERE tenant_id=$1 AND customer_id=$2 ORDER BY created_at", [owner.tenant_id, customer.id]))[0];
    const reminders = (id, statuses = "true") => sql(`SELECT status,status_reason,next_attempt_at,entity_fingerprint FROM notifications WHERE entity_id=$1 AND event_type='service.reminder' AND channel='IN_APP' AND ${statuses} ORDER BY next_attempt_at`, [id]);
    const patch = (id, body, session = owner, version) => h.request("PATCH", `/api/service-schedules/${id}`, { expected_version: version, ...body }, session, { "Idempotency-Key": randomUUID() });

    await t.test("rules: owner/admin configure; offsets and intervals are validated", async () => {
      assert.equal((await req("PUT", `/api/recurrence-rules/${svc.id}`, { interval_days: 30, reminder_offsets: [7, 1] }, dispatcher)).status, 403);
      for (const bad of [{ interval_days: 3, reminder_offsets: [7] }, { interval_days: 30, reminder_offsets: [] }, { interval_days: 30, reminder_offsets: [91] }, { interval_days: 30, reminder_offsets: [1, 2, 3, 4, 5, 6] }, { interval_days: 30, reminder_offsets: [-1] }])
        assert.equal((await req("PUT", `/api/recurrence-rules/${svc.id}`, bad, owner)).status, 400, JSON.stringify(bad));
      const saved = await req("PUT", `/api/recurrence-rules/${svc.id}`, { interval_days: 30, reminder_offsets: [1, 7, 7] }, owner);
      assert.deepEqual([saved.status, saved.data.reminder_offsets, saved.data.version], [200, [7, 1], 1], "offsets are de-duplicated and ordered");
      assert.equal((await ok("GET", "/api/recurrence-rules", undefined, accountant, 200)).length, 1);
    });

    let first;
    await t.test("a completed job starts the cycle: due date from the rule, reminders planned at 09:00 local per offset", async () => {
      first = await ok("POST", "/api/jobs", { ...(await (async () => { const date = day(offset++); const quote = await ok("POST", "/api/availability", { date, items: items(asset.id) }, owner); return { date, minute: 600, site_id: site.id, items: items(asset.id), quote_fingerprint: quote.quote_fingerprint, customer_id: customer.id, technician_id: tech.user_id }; })()) }, owner);
      await finish(first);
      const s = await schedule();
      const today = (await sql("SELECT (now() AT TIME ZONE 'Asia/Bangkok')::date::text d"))[0].d;
      assert.equal(s.l, today);
      assert.equal(s.d, (await sql("SELECT ($1::date+30)::text d", [today]))[0].d, "due = today + interval");
      assert.deepEqual([s.status, s.asset_id, s.interval_days, s.reminder_offsets], ["ACTIVE", asset.id, 30, [7, 1]]);
      const planned = await reminders(s.id);
      assert.equal(planned.length, 2);
      const expected = (await sql("SELECT (($1::date-7+time '09:00') AT TIME ZONE 'Asia/Bangkok') a,(($1::date-1+time '09:00') AT TIME ZONE 'Asia/Bangkok') b", [s.d]))[0];
      assert.deepEqual(planned.map((r) => [r.status, new Date(r.next_attempt_at).getTime()]), [["queued", expected.a.getTime()], ["queued", expected.b.getTime()]]);
      assert.ok(planned.every((r) => r.entity_fingerprint === `${s.id}|${s.d}`));
      assert.deepEqual(await deliverDue(h.db).then((c) => c.delivered || 0).then((n) => (n >= 0 ? "ran" : "")), "ran");
      assert.equal((await reminders(s.id, "status='delivered'")).length, 0, "future reminders are not sent early");
      assert.equal((await ok("GET", "/api/service-schedules", undefined, dispatcher, 200)).length, 1);
    });

    await t.test("due reminders are delivered with the due date; stale or edited schedules cancel and replan them", async () => {
      const s = await schedule();
      await admin.query("UPDATE notifications SET next_attempt_at=now() WHERE entity_id=$1 AND status='queued' AND next_attempt_at=(SELECT min(next_attempt_at) FROM notifications WHERE entity_id=$1 AND status='queued')", [s.id]);
      await deliverDue(h.db);
      const sent = await sql("SELECT body,status FROM notifications WHERE entity_id=$1 AND status='delivered'", [s.id]);
      assert.equal(sent.length, 1);
      assert.match(sent[0].body, /ล้างแอร์/);
      assert.equal((await ok("GET", "/api/notifications", undefined, login, 200)).filter((n) => n.event_type === "service.reminder" && n.status === "delivered").length, 1);
      assert.equal((await patch(s.id, { next_due_on: day(60) }, owner)).status, 428);
      assert.equal((await patch(s.id, { next_due_on: day(60) }, owner, s.version + 5)).data.error, "VERSION_CONFLICT");
      const moved = await patch(s.id, { next_due_on: day(60) }, dispatcher, s.version);
      assert.equal(moved.status, 200, JSON.stringify(moved.data));
      assert.deepEqual([moved.data.next_due_on, moved.data.version, moved.data.reminders_planned], [day(60), s.version + 1, 2]);
      const rows = await reminders(s.id);
      assert.deepEqual(rows.map((r) => r.status).sort(), ["cancelled", "delivered", "queued", "queued"].sort(), "old queued reminder cancelled, the sent one stays, two new planned");
      assert.ok(rows.filter((r) => r.status === "cancelled").every((r) => r.status_reason === "SCHEDULE_CHANGED"));
      // a reminder that slipped through is rechecked at send time
      await admin.query("UPDATE notifications SET next_attempt_at=now() WHERE entity_id=$1 AND status='queued'", [s.id]);
      await admin.query("UPDATE service_schedules SET next_due_on=next_due_on+1 WHERE id=$1", [s.id]);
      await deliverDue(h.db);
      assert.equal((await reminders(s.id, "status='cancelled'")).length, 3, "stale fingerprints are cancelled instead of sent");
      await admin.query("UPDATE service_schedules SET next_due_on=next_due_on-1 WHERE id=$1", [s.id]);
    });

    await t.test("customer preferences: pause and cancel their own reminders only; dates stay staff-managed", async () => {
      let s = await schedule();
      assert.equal((await patch(s.id, { next_due_on: day(5) }, login, s.version)).status, 403);
      assert.equal((await patch(s.id, { status: "PAUSED" }, login2, s.version)).status, 404, "another customer cannot touch it");
      assert.equal((await ok("GET", "/api/service-schedules", undefined, login2, 200)).length, 0);
      const paused = await patch(s.id, { status: "PAUSED" }, login, s.version);
      assert.deepEqual([paused.status, paused.data.status, paused.data.reminders_planned], [200, "PAUSED", 0]);
      assert.equal((await reminders(s.id, "status='queued'")).length, 0, "pausing cancels queued reminders");
      s = await schedule();
      const resumed = await patch(s.id, { status: "ACTIVE" }, login, s.version);
      assert.equal(resumed.data.status, "ACTIVE");
      assert.ok((await reminders(s.id, "status='queued'")).length >= 1, "resuming replans");
      await assert.rejects(h.tenantTx(login, (c) => c.query("UPDATE service_schedules SET next_due_on=current_date")), /SCHEDULE_CUSTOMER_FORBIDDEN/, "direct SQL cannot move dates either");
      await assert.rejects(h.tenantTx(login, (c) => c.query("INSERT INTO service_schedules(tenant_id,customer_id,service_id,interval_days,reminder_offsets,last_service_on,next_due_on) VALUES(public.authenticated_tenant(),$1,$2,30,'{7}',current_date,current_date)", [customer.id, svc.id])), { code: "42501" });
      assert.deepEqual((await h.tenantTx(other, (c) => c.query("SELECT (SELECT count(*) FROM service_schedules)::int a,(SELECT count(*) FROM service_recurrence_rules)::int b"))).rows[0], { a: 0, b: 0 });
    });

    await t.test("repeat booking stays OWN and commission-free; it parks reminders; cancelling resumes them; completing restarts the cycle", async () => {
      const s = await schedule();
      assert.equal((await book(owner, { source: "JOB_EXCHANGE", rebook_of: first.id })).data.error, "REBOOK_MUST_BE_OWN", "an inactive channel may not carry a repeat booking");
      const attempt = await book(owner, { rebook_of: first.id, source: "MARKETPLACE" });
      assert.equal(attempt.status, 400);
      assert.equal((await book(login, { rebook_of: randomUUID() })).status >= 400, true, "must reference a real previous job");
      const unaccepted = await ok("POST", "/api/jobs", { ...(await (async () => { const date = day(offset++); const quote = await ok("POST", "/api/availability", { date, items: items(null) }, owner); return { date, minute: 600, site_id: site2.id, items: items(null), quote_fingerprint: quote.quote_fingerprint, customer_id: customer2.id, technician_id: tech.user_id }; })()) }, owner);
      assert.equal((await book(login, { rebook_of: unaccepted.id })).status >= 400, true, "another customer's job cannot be rebooked");
      const rebooked = await book(login, { rebook_of: first.id, source: "MARKETPLACE" });
      assert.equal(rebooked.status, 201, JSON.stringify(rebooked.data));
      assert.deepEqual([rebooked.data.rebook_of, rebooked.data.source, rebooked.data.marketplace_fee_satang], [first.id, "OWN", 0], "customer input cannot change the channel");
      assert.equal(rebooked.data.state, "REQUESTED");
      assert.equal((await req("POST", `/api/jobs/${rebooked.data.id}/request/accept`, {}, owner)).status, 201, "the shop confirms the repeat booking");
      rebooked.data = (await req("GET", `/api/jobs/${rebooked.data.id}`, undefined, owner)).data;
      let now = await schedule();
      assert.deepEqual([now.status, now.rebooked_job_id], ["REBOOKED", rebooked.data.id]);
      assert.equal((await reminders(s.id, "status='queued'")).length, 0, "no reminders while a visit is booked");
      await assert.rejects(admin.query("UPDATE jobs SET rebook_of=NULL WHERE id=$1", [rebooked.data.id]), /REBOOK_IMMUTABLE/);
      await ok("POST", `/api/jobs/${rebooked.data.id}/transition`, { action: "cancel", reason: "ลูกค้าเลื่อน" }, login);
      now = await schedule();
      assert.deepEqual([now.status, now.rebooked_job_id], ["ACTIVE", null]);
      assert.ok((await reminders(s.id, "status='queued'")).length >= 1, "cancelling the visit resumes reminders");
      const again = await book(login, { rebook_of: first.id });
      const accepted = await req("POST", `/api/jobs/${again.data.id}/request/accept`, {}, owner);
      assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
      await finish(accepted.data);
      now = await schedule();
      const today = (await sql("SELECT (now() AT TIME ZONE 'Asia/Bangkok')::date::text d"))[0].d;
      assert.deepEqual([now.status, now.l, now.d, now.version > s.version], ["ACTIVE", today, (await sql("SELECT ($1::date+30)::text d", [today]))[0].d, true]);
      const history = await ok("GET", `/api/customers/${customer.id}/history`, undefined, owner, 200);
      assert.equal(history.jobs.filter((j) => j.rebook_of === first.id).length, 2, "repeat-booking history is kept");
      assert.equal(history.schedules.length, 1);
      assert.equal((await ok("GET", `/api/assets/${asset.id}/history`, undefined, owner, 200)).schedules.length, 1);
      const fees = await sql("SELECT count(*)::int n FROM jobs WHERE tenant_id=$1 AND (marketplace_fee_satang<>0 OR (rebook_of IS NOT NULL AND source<>'OWN'))", [owner.tenant_id]);
      assert.equal(fees[0].n, 0);
    });

    await t.test("customer opt-out is respected: a cancelled schedule is not revived by the next completed job", async () => {
      const s = await schedule();
      await patch(s.id, { status: "CANCELLED" }, login, s.version);
      assert.equal((await reminders(s.id, "status='queued'")).length, 0);
      const job = (await book(owner)).data;
      await finish(job);
      assert.equal((await schedule()).status, "CANCELLED");
      assert.equal((await reminders(s.id, "status='queued'")).length, 0);
      assert.equal((await patch(s.id, { status: "ACTIVE" }, login, (await schedule()).version)).status >= 400, true, "customers cannot undo an opt-out through direct edits of a cancelled schedule");
      assert.equal((await patch(s.id, { status: "ACTIVE" }, owner, (await schedule()).version)).status, 200, "staff can reactivate with the customer's consent");
    });

    await t.test("due-service dashboard shows overdue, upcoming and reminder progress to staff only", async () => {
      const s = await schedule();
      await admin.query("UPDATE service_schedules SET next_due_on=current_date-3 WHERE id=$1", [s.id]);
      const board = await ok("GET", "/api/retention/due?days=30", undefined, dispatcher, 200);
      const row = board.due.find((r) => r.id === s.id);
      assert.deepEqual([row.customer_name, row.service_name, row.asset_name, row.days_until_due < 0], ["คุณสมชาย", "ล้างแอร์", "แอร์ห้องนอน", true]);
      assert.ok(row.reminders_sent >= 1 && "reminders_queued" in row);
      assert.equal((await h.request("GET", "/api/retention/due", undefined, login)).status, 403);
      assert.equal((await h.request("GET", "/api/retention/due", undefined, tech)).status, 403);
      assert.deepEqual((await ok("GET", "/api/retention/due?days=30", undefined, other, 200)).due, []);
      assert.equal((await h.request("GET", "/api/retention/due?days=9999", undefined, owner)).status, 400);
    });

    await t.test("quote follow-up: planned from the tenant setting, cancelled once decided, listed for staff, off when set to zero", async () => {
      await ok("PUT", "/api/finance-settings", { quote_follow_up_days: 2 }, owner, 200);
      const quote = (b = {}) => ok("POST", "/api/quotations", { customer_id: customer.id, lines: [{ description: "เปลี่ยนอะไหล่", qty: 1, unit_satang: 100000 }], ...b }, accountant);
      const q1 = await quote();
      const follow = (id) => sql("SELECT status,status_reason,next_attempt_at FROM notifications WHERE entity_id=$1 AND event_type='quote.follow_up' AND channel='IN_APP'", [id]);
      const planned = await follow(q1.id);
      assert.equal(planned.length, 1);
      const expected = (await sql("SELECT ((((issued_at AT TIME ZONE 'Asia/Bangkok')::date+2)+time '09:00') AT TIME ZONE 'Asia/Bangkok') a FROM documents WHERE id=$1", [q1.id]))[0].a.getTime();
      assert.deepEqual([planned[0].status, new Date(planned[0].next_attempt_at).getTime()], ["queued", expected]);
      await ok("POST", `/api/documents/${q1.id}/decision`, { decision: "APPROVED" }, login);
      await admin.query("UPDATE notifications SET next_attempt_at=now() WHERE entity_id=$1", [q1.id]);
      await deliverDue(h.db);
      assert.deepEqual((await follow(q1.id)).map((r) => [r.status, r.status_reason]), [["cancelled", "QUOTATION_DECIDED"]], "no nagging after the customer decided");
      const q2 = await quote();
      await admin.query("UPDATE notifications SET next_attempt_at=now() WHERE entity_id=$1", [q2.id]);
      await deliverDue(h.db);
      assert.deepEqual((await follow(q2.id)).map((r) => r.status), ["delivered"], "still undecided: the reminder goes out");
      await ok("PUT", "/api/finance-settings", { quote_follow_up_days: 0 }, owner, 200);
      const q3 = await quote();
      assert.equal((await follow(q3.id)).length, 0, "0 disables follow-up");
      const board = await ok("GET", "/api/retention/due", undefined, owner, 200);
      assert.deepEqual(board.quote_follow_ups.map((q) => q.id).sort(), [q2.id, q3.id].sort());
      assert.equal(board.quote_follow_ups.find((q) => q.id === q2.id).follow_ups_sent, 1);
      assert.equal((await h.request("PUT", "/api/finance-settings", { quote_follow_up_days: 99 }, owner)).status, 400);
    });
  } finally {
    await h.close();
    await admin.end();
  }
});
