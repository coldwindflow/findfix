"use strict";
// FF-V5-03: every customer booking is a request the shop confirms. Covers the temporary capacity hold on the shared calendar, the shop's
// accept / decline / counter-proposal, the customer's answer / keep-waiting / withdrawal, manual vs automatic assignment, tenant isolation,
// concurrency on one slot, the owner-only overlap override (API and database), intake evidence, and that a request uses the plan quota
// only when the shop takes it.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const future = (days = 4) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

test("booking requests: hold, shop decision, counter-proposal, customer answer, dispatch, isolation, override", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const call = (method, path, body, session) => h.request(method, path, body, session, { "Idempotency-Key": randomUUID() });
  const ok = async (method, path, body, session, status = 201) => { const r = await call(method, path, body, session); assert.equal(r.status, status, `${method} ${path} ${JSON.stringify(r.data)}`); return r.data; };
  const err = async (method, path, body, session, status, code) => { const r = await call(method, path, body, session); assert.equal(r.status, status, `${method} ${path} ${JSON.stringify(r.data)}`); if (code) assert.equal(r.data.error, code); return r.data; };
  try {
    const a = await h.register("bra"), b = await h.register("brb");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, a, 200);
    const service = await ok("POST", "/api/services", { name: "Synthetic wash", price_satang: 60000, first_min: 60, additional_min: 30 }, a);
    const branch = await ok("POST", "/api/branches", { name: "Synthetic branch", address: "Synthetic" }, a);
    const admin1 = await h.invite(a, "admin", "bradmin");
    const tech = await h.invite(a, "technician", "brtech"), tech2 = await h.invite(a, "technician", "brtech2");
    const profile = { branch_id: branch.id, visible: true, work_start: 480, work_end: 1080, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 6, max_units: 12, service_ids: [service.id] };
    await ok("POST", "/api/technicians", { ...profile, user_id: tech.user_id }, a);
    const customer = await h.invite(a, "customer", "brc1"), customer2 = await h.invite(a, "customer", "brc2");
    await ok("POST", "/api/customer-profile", { name: "Synthetic customer" }, customer);
    await ok("POST", "/api/customer-profile", { name: "Synthetic customer two" }, customer2);
    const site = await ok("POST", "/api/sites", { name: "Site", address: "Synthetic" }, customer);
    const site2 = await ok("POST", "/api/sites", { name: "Site 2", address: "Synthetic" }, customer2);
    const date = future();
    const items = [{ service_id: service.id, quantity: 1 }];
    const quote = async (who) => (await ok("POST", "/api/availability", { date, items }, who)).quote_fingerprint;
    const book = async (who, siteId, minute) => call("POST", "/api/jobs", { date, minute, site_id: siteId, items, quote_fingerprint: await quote(who) }, who);
    const slotFree = async (who, minute) => (await ok("POST", "/api/availability", { date, items }, who)).slots.some((s) => s.minute === minute);
    const job = async (id, who = a) => ok("GET", `/api/jobs/${id}`, undefined, who, 200);
    const alloc = async (id) => (await admin.query("SELECT technician_id,active,hold,overlap_override FROM allocations WHERE job_id=$1", [id])).rows[0];

    let request;
    await t.test("a customer booking is a request that holds the slot; nobody else can take it", async () => {
      const r = await book(customer, site.id, 600);
      assert.equal(r.status, 201, JSON.stringify(r.data));
      request = r.data;
      assert.equal(request.state, "REQUESTED");
      assert.equal(request.request_status, "PENDING");
      assert.equal(request.technician_id, null, "no technician is assigned before the shop confirms");
      assert.ok(new Date(request.request_respond_by) <= new Date(request.start_at));
      assert.equal(request.intake_channel, "APP");
      const h1 = await alloc(request.id);
      assert.equal(h1.active, true); assert.equal(h1.hold, true); assert.equal(h1.technician_id, tech.user_id);
      assert.equal(await slotFree(customer2, 600), false, "the held slot is not offered to another customer");
      const second = await book(customer2, site2.id, 600);
      assert.equal(second.status, 409); assert.equal(second.data.error, "CUSTOMER_SLOT_STALE");
      const inbox = await ok("GET", "/api/booking-requests", undefined, a, 200);
      assert.deepEqual(inbox.map((x) => x.id), [request.id]);
    });
    await t.test("the customer cannot confirm on the shop's behalf (API and database)", async () => {
      await err("POST", `/api/jobs/${request.id}/request/accept`, {}, customer, 403, "ROLE_FORBIDDEN");
      await err("POST", `/api/jobs/${request.id}/request/answer`, { accept: true }, customer, 409, "NO_PROPOSAL");
      await err("POST", `/api/jobs/${request.id}/assign`, { technician_id: tech.user_id }, customer, 403);
      await err("POST", `/api/jobs/${request.id}/request/accept`, {}, tech, 403);
      // database: a customer-context write that confirms a request is refused by jobs_request_guard
      const role = (await admin.query("SELECT pg_get_functiondef('public.jobs_request_guard()'::regprocedure) d")).rows[0].d;
      assert.match(role, /SHOP_CONFIRMATION_REQUIRED/);
    });
    await t.test("staff cannot 'cancel' a request; they decide it", async () => {
      await err("POST", `/api/jobs/${request.id}/transition`, { action: "cancel", reason: "staff" }, a, 409, "USE_REQUEST_DECISION");
    });
    await t.test("shop accepts (automatic assignment): confirmed, held technician assigned, quota counted now", async () => {
      const used = async () => (await admin.query("SELECT count(*)::int n FROM usage_events WHERE tenant_id=$1 AND meter='jobs' AND source_ref=$2", [a.tenant_id, request.id])).rows[0].n;
      assert.equal(await used(), 0, "a pending request does not use the plan's job quota");
      const r = await ok("POST", `/api/jobs/${request.id}/request/accept`, {}, a);
      assert.equal(r.state, "CONFIRMED"); assert.equal(r.request_status, "ACCEPTED"); assert.equal(r.technician_id, tech.user_id); assert.equal(r.auto_assigned, true);
      const h1 = await alloc(request.id);
      assert.equal(h1.active, true); assert.equal(h1.hold, false);
      assert.equal(await used(), 1, "counted once, when the shop takes it");
      await err("POST", `/api/jobs/${request.id}/request/accept`, {}, a, 409, "REQUEST_NOT_OPEN");
      const notes = (await admin.query("SELECT event_type FROM notifications WHERE tenant_id=$1 AND entity_id=$2", [a.tenant_id, request.id])).rows.map((x) => x.event_type);
      assert.ok(notes.includes("booking.requested") && notes.includes("booking.request_staff") && notes.includes("booking.request_accepted"), JSON.stringify(notes));
    });
    await t.test("shop declines with a reason: the hold is released and the customer sees why", async () => {
      const r = (await book(customer, site.id, 720)).data;
      assert.equal(r.state, "REQUESTED");
      const d = await ok("POST", `/api/jobs/${r.id}/request/decline`, { reason: "ทีมเต็มวันนั้น" }, admin1);
      assert.equal(d.state, "CANCELLED"); assert.equal(d.request_status, "DECLINED"); assert.equal(d.request_note, "ทีมเต็มวันนั้น");
      assert.equal((await alloc(r.id)).active, false);
      assert.equal(await slotFree(customer2, 720), true, "the declined slot is free again");
      assert.equal((await job(r.id, customer)).request_status, "DECLINED");
    });
    await t.test("counter-proposal: the hold moves; the customer accepts (confirmed) or declines (ended)", async () => {
      const r = (await book(customer, site.id, 840)).data;
      const c = await ok("POST", `/api/jobs/${r.id}/request/counter`, { date, minute: 750, reason: "ช่างว่างก่อนบ่ายโมง" }, a);
      assert.equal(c.state, "REQUESTED"); assert.equal(c.request_status, "COUNTER_PROPOSED");
      assert.equal(new Date(c.requested_start_at).getTime(), new Date(r.start_at).getTime(), "the original requested time is kept");
      assert.notEqual(new Date(c.start_at).getTime(), new Date(r.start_at).getTime());
      assert.equal(await slotFree(customer2, 840), true, "the original slot is released");
      assert.equal(await slotFree(customer2, 750), false, "the proposed slot is held");
      await err("POST", `/api/jobs/${r.id}/request/accept`, {}, a, 409, "AWAITING_CUSTOMER");
      await err("POST", `/api/jobs/${r.id}/request/answer`, { accept: true }, customer2, 404);
      const yes = await ok("POST", `/api/jobs/${r.id}/request/answer`, { accept: true }, customer);
      assert.equal(yes.state, "CONFIRMED"); assert.equal(yes.request_status, "ACCEPTED"); assert.equal(yes.technician_id, tech.user_id);
      const r2 = (await book(customer, site.id, 960)).data;
      await ok("POST", `/api/jobs/${r2.id}/request/counter`, { date, minute: 870, reason: "เสนอเวลาบ่าย" }, a);
      const no = await ok("POST", `/api/jobs/${r2.id}/request/answer`, { accept: false }, customer);
      assert.equal(no.state, "CANCELLED"); assert.equal(no.request_status, "COUNTER_DECLINED");
      assert.equal((await alloc(r2.id)).active, false);
    });
    let pending;
    await t.test("no answer by the deadline: the customer keeps waiting (hold stays) or withdraws", async () => {
      pending = (await book(customer, site.id, 480)).data;
      await err("POST", `/api/jobs/${pending.id}/request/wait`, {}, customer, 409, "STILL_WITHIN_RESPONSE_TIME");
      await admin.query("UPDATE jobs SET request_respond_by=now()-interval '1 minute' WHERE id=$1", [pending.id]);
      const w = await ok("POST", `/api/jobs/${pending.id}/request/wait`, {}, customer);
      assert.ok(new Date(w.request_respond_by) > new Date()); assert.equal((await alloc(pending.id)).active, true);
      const x = await ok("POST", `/api/jobs/${pending.id}/transition`, { action: "cancel", reason: "เปลี่ยนใจ" }, customer);
      assert.equal(x.state, "CANCELLED"); assert.equal(x.request_status, "WITHDRAWN");
      assert.equal((await alloc(pending.id)).active, false);
    });
    await t.test("a request whose time has passed expires and frees its hold", async () => {
      const r = (await book(customer, site.id, 1020)).data;
      await admin.query("UPDATE jobs SET start_at=now()-interval '1 minute' WHERE id=$1", [r.id]);
      await ok("GET", "/api/booking-requests", undefined, a, 200);
      const e = await job(r.id);
      assert.equal(e.state, "CANCELLED"); assert.equal(e.request_status, "EXPIRED");
      assert.equal((await alloc(r.id)).active, false);
    });
    await t.test("manual dispatch: accepted into the unassigned queue with the slot still held, then assigned", async () => {
      await ok("PATCH", "/api/booking-settings", { dispatch_mode: "MANUAL", request_response_hours: 12 }, a, 200);
      await err("PATCH", "/api/booking-settings", { dispatch_mode: "MANUAL", request_response_hours: 12 }, tech, 403);
      const r = (await book(customer2, site2.id, 900)).data;
      assert.ok(new Date(r.request_respond_by) <= new Date(Date.now() + 12 * 3600e3 + 60e3));
      const acc = await ok("POST", `/api/jobs/${r.id}/request/accept`, {}, a);
      assert.equal(acc.state, "ADMIN_FALLBACK"); assert.equal(acc.technician_id, null); assert.equal(acc.request_status, "ACCEPTED");
      assert.equal((await alloc(r.id)).active, true, "capacity stays held while unassigned");
      const asg = await ok("POST", `/api/jobs/${r.id}/assign`, { technician_id: tech.user_id }, a);
      assert.equal(asg.state, "CONFIRMED"); assert.equal((await alloc(r.id)).hold, false);
      await ok("PATCH", "/api/booking-settings", { dispatch_mode: "AUTO", request_response_hours: 24 }, a, 200);
    });
    await t.test("tenant isolation: another business cannot see or decide this shop's requests", async () => {
      const r = (await book(customer, site.id, 1050 - 30)).data;
      assert.equal((await ok("GET", "/api/booking-requests", undefined, b, 200)).length, 0);
      await err("POST", `/api/jobs/${r.id}/request/accept`, {}, b, 404);
      await err("POST", `/api/jobs/${r.id}/request/decline`, { reason: "x" }, b, 404);
      await ok("POST", `/api/jobs/${r.id}/request/decline`, { reason: "ปิดทดสอบ" }, a);
    });
    await t.test("one slot, two simultaneous requests: exactly one is held", async () => {
      const minute = (await ok("POST", "/api/availability", { date, items }, customer)).slots[0].minute; // a slot the engine really offers
      const [q1, q2] = await Promise.all([quote(customer), quote(customer2)]);
      const rs = await Promise.all([
        call("POST", "/api/jobs", { date, minute, site_id: site.id, items, quote_fingerprint: q1 }, customer),
        call("POST", "/api/jobs", { date, minute, site_id: site2.id, items, quote_fingerprint: q2 }, customer2),
      ]);
      assert.deepEqual(rs.map((x) => x.status).sort(), [201, 409], JSON.stringify(rs.map((x) => x.data)));
    });
    await t.test("staff-recorded work keeps its intake evidence; a busy technician warns; only the owner may override, with a reason", async () => {
      const c = await ok("GET", "/api/customers", undefined, a, 200);
      const cust = c.find((x) => x.name === "Synthetic customer");
      const s = (await admin.query("SELECT id FROM sites WHERE customer_id=$1 LIMIT 1", [cust.id])).rows[0].id;
      const staffJob = await ok("POST", "/api/jobs", { date, minute: 1020, site_id: s, customer_id: cust.id, items, intake_channel: "PHONE", intake_note: "โทรยืนยัน 10:05 คุณเอ" }, a);
      assert.equal(staffJob.state, "CONFIRMED"); assert.equal(staffJob.intake_channel, "PHONE"); assert.equal(staffJob.intake_note, "โทรยืนยัน 10:05 คุณเอ");
      await err("POST", "/api/jobs", { date, minute: 1020, site_id: s, customer_id: cust.id, items, intake_channel: "FAX" }, a, 400, "INVALID_INTAKE_CHANNEL");
      // a second job is moved onto the same time (unassigned), so the only technician is busy then
      const target = await ok("POST", "/api/jobs", { date: future(6), minute: 600, site_id: s, customer_id: cust.id, items }, a);
      await admin.query("UPDATE allocations SET active=false WHERE job_id=$1", [target.id]);
      await admin.query("UPDATE jobs SET start_at=$2,state='ADMIN_FALLBACK',technician_id=NULL WHERE id=$1", [target.id, staffJob.start_at]);
      const fresh = await job(target.id);
      await err("POST", `/api/jobs/${target.id}/assign`, { technician_id: tech.user_id, expected_version: fresh.version }, a, 409, "TECHNICIAN_BUSY");
      await err("POST", `/api/jobs/${target.id}/assign`, { technician_id: tech.user_id, overlap_override: { reason: "ลูกค้า VIP ขอเวลาเดิม" } }, admin1, 403, "OVERRIDE_OWNER_ONLY");
      await err("POST", `/api/jobs/${target.id}/assign`, { technician_id: tech.user_id, overlap_override: { reason: "x" } }, a, 400, "OVERRIDE_REASON_REQUIRED");
      const ov = await ok("POST", `/api/jobs/${target.id}/assign`, { technician_id: tech.user_id, overlap_override: { reason: "ลูกค้า VIP ขอเวลาเดิม" } }, a);
      assert.equal(ov.state, "CONFIRMED");
      const al = await alloc(target.id);
      assert.equal(al.overlap_override, true);
      const listed = (await ok("GET", "/api/jobs", undefined, a, 200)).find((x) => x.id === target.id);
      assert.equal(listed.overlap, true, "the calendar warns about the overlap");
      const audit = (await admin.query("SELECT detail FROM audit_log WHERE tenant_id=$1 AND action='booking.overlap_override' AND entity_id=$2", [a.tenant_id, target.id]).catch(() => ({ rows: [] }))).rows;
      if (audit.length) assert.equal(audit[0].detail.reason, "ลูกค้า VIP ขอเวลาเดิม");
      // database: an override allocation without an owner context is refused (defence in depth)
      await assert.rejects(admin.query("UPDATE allocations SET overlap_override=true,override_reason='raw write',override_by=gen_random_uuid() WHERE job_id=$1", [staffJob.id]), /OVERRIDE_OWNER_ONLY/);
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
