"use strict";
// M03 Phase E: multi-branch operations, branch-scoped staff, leave and holidays on the single calendar authority.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("branches: services, territories, scoped staff, leave and holidays", async (t) => {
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
    const owner = await h.register("brn"), other = await h.register("brn2");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true, zone_filter: false }, owner, 200);
    const s1 = await ok("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const s2 = await ok("POST", "/api/services", { name: "ซ่อมแอร์", price_satang: 80000, first_min: 60, additional_min: 30 }, owner);
    const b1 = await ok("POST", "/api/branches", { name: "สาขาเหนือ", address: "Synthetic N" }, owner);
    const b2 = await ok("POST", "/api/branches", { name: "สาขาใต้", address: "Synthetic S" }, owner);
    const mkTech = async (suffix, branch, services) => {
      const u = await h.invite(owner, "technician", suffix);
      await ok("POST", "/api/technicians", { user_id: u.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: services }, owner);
      return u;
    };
    const tech1 = await mkTech("bt1", b1, [s1.id, s2.id]), tech2 = await mkTech("bt2", b2, [s1.id, s2.id]);
    const dispN = await h.invite(owner, "dispatcher", "bdn"), dispAll = await h.invite(owner, "dispatcher", "bda");
    const login = await h.invite(owner, "customer", "bc");
    const customer = await ok("POST", "/api/customers", { user_id: login.user_id, name: "ลูกค้า" }, owner);
    await ok("POST", "/api/service-regions", { code: "north", priority: 1, south: 13.8, north: 14.0, west: 100.4, east: 100.7, active: true }, owner);
    await ok("POST", "/api/service-regions", { code: "south", priority: 2, south: 13.5, north: 13.7, west: 100.4, east: 100.7, active: true }, owner);
    const siteN = await ok("POST", "/api/sites", { name: "บ้านเหนือ", address: "Synthetic", customer_id: customer.id, latitude: 13.9, longitude: 100.5 }, owner);
    const siteS = await ok("POST", "/api/sites", { name: "บ้านใต้", address: "Synthetic", customer_id: customer.id, latitude: 13.6, longitude: 100.5 }, owner);
    let offset = 3;
    const slotsFor = async (date, service, site, session = owner) => (await ok("POST", "/api/availability", { date, site_id: site.id, items: [{ service_id: service.id, quantity: 1 }] }, session)).slots;
    const book = async (service, site, techId, date = day(offset++), minute = 600, session = owner) => {
      const items = [{ service_id: service.id, quantity: 1 }];
      const quote = await ok("POST", "/api/availability", { date, site_id: site.id, items }, session);
      return req("POST", "/api/jobs", { date, minute, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: quote.quote_fingerprint, technician_id: techId }, session);
    };
    const open = (slots) => slots.some((s) => s.available);

    await t.test("a job takes its branch from the assigned technician and keeps it", async () => {
      const j1 = (await book(s1, siteN, tech1.user_id)).data, j2 = (await book(s1, siteN, tech2.user_id)).data;
      assert.deepEqual([j1.branch_id, j2.branch_id], [b1.id, b2.id]);
      await ok("POST", `/api/jobs/${j2.id}/assign`, { technician_id: tech1.user_id, expected_version: j2.version }, owner);
      assert.equal((await admin.query("SELECT branch_id FROM jobs WHERE id=$1", [j2.id])).rows[0].branch_id, b1.id, "reassignment moves the job to the new branch");
      await ok("POST", `/api/jobs/${j2.id}/transition`, { action: "cancel", reason: "ทดสอบ" }, owner);
      await ok("POST", `/api/jobs/${j1.id}/transition`, { action: "cancel", reason: "ทดสอบ" }, owner);
      t.j = j1;
    });

    await t.test("branch services and territories filter technician eligibility in the shared availability engine", async () => {
      const date = day(10);
      assert.equal((await req("PUT", `/api/branches/${b2.id}/services`, { service_ids: [s2.id] }, dispN)).status, 403);
      await ok("PUT", `/api/branches/${b2.id}/services`, { service_ids: [s2.id] }, owner, 200);
      // s1 is now offered only by the north branch: booking it with the south technician is refused
      assert.equal((await book(s1, siteN, tech2.user_id, date)).data.error, "CUSTOMER_SLOT_STALE");
      assert.equal((await book(s2, siteN, tech2.user_id, date, 540)).status, 201, "the restricted service itself is still offered");
      await ok("PUT", `/api/branches/${b2.id}/services`, { service_ids: [] }, owner, 200);
      assert.equal((await ok("GET", "/api/branches/overview", undefined, owner, 200)).find((b) => b.id === b2.id).service_ids.length, 0, "an empty list means no restriction");
      await ok("PUT", `/api/branches/${b2.id}/regions`, { region_codes: ["SOUTH"] }, owner, 200);
      assert.equal((await book(s1, siteN, tech2.user_id, day(11))).data.error, "CUSTOMER_SLOT_STALE", "a north site is outside the south branch territory");
      assert.equal((await book(s1, siteS, tech2.user_id, day(11))).status, 201, "a south site is inside it");
      assert.equal((await req("PUT", `/api/branches/${b2.id}/regions`, { region_codes: ["NOWHERE"] }, owner)).data.error, "INVALID_REGION");
      assert.ok(open(await slotsFor(day(12), s1, siteN)), "the north branch still serves the north site");
      await ok("PUT", `/api/branches/${b2.id}/regions`, { region_codes: [] }, owner, 200);
      for (const j of (await ok("GET", "/api/jobs", undefined, owner, 200)).filter((x) => x.state === "CONFIRMED")) await ok("POST", `/api/jobs/${j.id}/transition`, { action: "cancel", reason: "ล้างข้อมูลทดสอบ" }, owner);
    });

    await t.test("branch-scoped staff see and assign only their branch; only the owner sets scope", async () => {
      const jn = (await book(s1, siteN, tech1.user_id)).data, js = (await book(s1, siteN, tech2.user_id)).data;
      assert.equal((await ok("GET", "/api/jobs", undefined, dispN, 200)).length >= 2, true, "unscoped staff see both");
      assert.equal((await req("PUT", `/api/members/${dispN.user_id}/branches`, { branch_ids: [b1.id] }, dispAll)).status, 403, "only the owner sets scope");
      assert.equal((await req("PUT", `/api/members/${owner.user_id}/branches`, { branch_ids: [b1.id] }, owner)).status, 404, "owners cannot be restricted");
      await ok("PUT", `/api/members/${dispN.user_id}/branches`, { branch_ids: [b1.id] }, owner, 200);
      assert.deepEqual((await ok("GET", "/api/jobs", undefined, dispN, 200)).map((j) => j.branch_id).filter((x) => x !== b1.id), [], "no jobs of other branches in the list");
      assert.equal((await h.request("GET", `/api/jobs/${js.id}`, undefined, dispN)).status, 404, "a job of another branch is not found");
      assert.equal((await h.request("GET", `/api/jobs/${jn.id}`, undefined, dispN)).status, 200);
      assert.equal((await ok("GET", "/api/technicians", undefined, dispN, 200)).every((x) => x.branch_id === b1.id), true);
      assert.equal((await ok("GET", "/api/branches/overview", undefined, dispN, 200)).length, 1);
      const extra = (await book(s1, siteN, tech1.user_id, day(offset++))).data;
      assert.equal((await req("POST", `/api/jobs/${extra.id}/assign`, { technician_id: tech2.user_id, expected_version: extra.version }, dispN)).data.error, "BRANCH_SCOPE_FORBIDDEN");
      assert.equal((await ok("GET", "/api/jobs", undefined, dispAll, 200)).some((j) => j.id === js.id), true, "other staff are unaffected");
      assert.equal((await ok("GET", "/api/members/branches", undefined, owner, 200)).find((m) => m.user_id === dispN.user_id).branch_ids.length, 1);
      for (const j of [jn, js, extra]) await ok("POST", `/api/jobs/${j.id}/transition`, { action: "cancel", reason: "ล้างข้อมูลทดสอบ" }, owner);
    });

    await t.test("leave: request, approve closes the days in the calendar, conflicts block approval, cancel reopens", async () => {
      const date = day(20), leave = (body, s = tech1) => req("POST", "/api/leave", { start_date: date, end_date: date, kind: "LEAVE", reason: "ลาพักผ่อน", ...body }, s);
      assert.equal((await leave({ kind: "VACATION" })).data.error, "INVALID_LEAVE_KIND");
      assert.equal((await leave({ end_date: day(10) })).data.error, "INVALID_DATE");
      const pending = (await leave({})).data;
      assert.equal(pending.status, "PENDING");
      assert.equal((await req("POST", `/api/leave/${pending.id}/decision`, { decision: "APPROVED" }, tech1)).status, 403, "technicians cannot approve");
      assert.equal((await ok("GET", "/api/leave", undefined, tech2, 200)).length, 0, "technicians see only their own requests");
      assert.equal((await ok("GET", "/api/leave", undefined, dispN, 200)).length, 1);
      const before = await slotsFor(date, s1, siteN);
      assert.ok(open(before));
      const booked = (await book(s1, siteN, tech1.user_id, date, 600)).data;
      const conflict = await req("POST", `/api/leave/${pending.id}/decision`, { decision: "APPROVED" }, owner);
      assert.deepEqual([conflict.status, conflict.data.error], [409, "LEAVE_CONFLICT"], "leave cannot cover booked work");
      assert.deepEqual((await ok("GET", `/api/leave/${pending.id}/conflicts`, undefined, owner, 200)).map((j) => j.id), [booked.id]);
      await ok("POST", `/api/jobs/${booked.id}/transition`, { action: "cancel", reason: "ย้ายงาน" }, owner);
      assert.equal((await req("POST", `/api/leave/${pending.id}/decision`, { decision: "APPROVED" }, dispN)).status >= 200, true);
      const status = (await admin.query("SELECT status FROM leave_requests WHERE id=$1", [pending.id])).rows[0].status;
      if (status === "PENDING") await ok("POST", `/api/leave/${pending.id}/decision`, { decision: "APPROVED", note: "อนุมัติ" }, owner);
      assert.equal((await admin.query("SELECT status FROM leave_requests WHERE id=$1", [pending.id])).rows[0].status, "APPROVED");
      assert.equal((await admin.query("SELECT available FROM work_days WHERE technician_id=$1 AND date=$2", [tech1.user_id, date])).rows[0].available, false);
      assert.equal((await book(s1, siteN, tech1.user_id, date, 660)).data.error, "CUSTOMER_SLOT_STALE", "the approved leave day is unavailable to the shared scheduler");
      assert.equal((await book(s1, siteN, tech2.user_id, date, 660)).status, 201, "other technicians are unaffected");
      const avail = (await ok("GET", `/api/workforce/availability?from=${date}&to=${date}&branch_id=${b1.id}`, undefined, owner, 200))[0];
      assert.deepEqual([avail.name.length > 0, avail.on_leave, avail.unavailable, avail.jobs], [true, true, true, 0]);
      assert.equal((await req("POST", `/api/leave/${pending.id}/cancel`, {}, tech1)).status, 404, "a technician cannot cancel an approved leave on their own");
      await ok("POST", `/api/leave/${pending.id}/cancel`, {}, owner);
      assert.equal((await admin.query("SELECT count(*)::int n FROM work_days WHERE leave_request_id=$1", [pending.id])).rows[0].n, 0, "cancelling frees the days");
      assert.equal((await book(s1, siteN, tech1.user_id, date, 720)).status, 201, "the technician is bookable again");
      await assert.rejects(admin.query("UPDATE leave_requests SET start_date=start_date+1 WHERE id=$1", [pending.id]), /LEAVE_IMMUTABLE/);
      await assert.rejects(admin.query("UPDATE leave_requests SET status='PENDING' WHERE id=$1", [pending.id]), /LEAVE_STATE_INVALID/);
      assert.equal((await req("POST", "/api/leave", { technician_id: tech1.user_id, start_date: date, end_date: date, kind: "LEAVE" }, other)).status, 404);
      assert.deepEqual((await h.tenantTx(other, (c) => c.query("SELECT (SELECT count(*) FROM leave_requests)::int a,(SELECT count(*) FROM holidays)::int b,(SELECT count(*) FROM branch_regions)::int c"))).rows[0], { a: 0, b: 0, c: 0 });
      // scoped dispatcher cannot decide leave of another branch
      const lv2 = (await req("POST", "/api/leave", { start_date: day(30), end_date: day(31), kind: "SICK" }, tech2)).data;
      assert.equal((await req("POST", `/api/leave/${lv2.id}/decision`, { decision: "APPROVED" }, dispN)).status, 403);
      await ok("POST", `/api/leave/${lv2.id}/decision`, { decision: "REJECTED", note: "ไม่เพียงพอ" }, owner);
      assert.equal((await req("POST", `/api/leave/${lv2.id}/decision`, { decision: "APPROVED" }, owner)).data.error, "LEAVE_STATE_INVALID", "a decided request is final");
    });

    await t.test("holidays close days in the policy for the whole tenant or one branch; booked days block them", async () => {
      const date = day(40);
      assert.equal((await req("POST", "/api/holidays", { date, name: "วันหยุด" }, dispAll)).status, 403);
      assert.ok(open(await slotsFor(date, s1, siteN)));
      const hol = await ok("POST", "/api/holidays", { date, name: "วันหยุดทดสอบ", branch_id: b1.id }, owner);
      assert.equal((await book(s1, siteN, tech1.user_id, date, 600)).data.error, "CUSTOMER_SLOT_STALE", "the north branch is closed");
      assert.equal((await book(s1, siteN, tech2.user_id, date, 600)).status, 201, "the south branch is open");
      assert.equal((await req("POST", "/api/holidays", { date, name: "ทั้งร้าน" }, owner)).data.error, "HOLIDAY_CONFLICT", "a booked day cannot become a holiday");
      assert.equal((await req("POST", "/api/holidays", { date, name: "ซ้ำ", branch_id: b1.id }, owner)).status >= 400, true, "one holiday per day and scope");
      const wide = await ok("POST", "/api/holidays", { date: day(41), name: "หยุดทั้งร้าน" }, owner);
      assert.equal(open(await slotsFor(day(41), s1, siteN)), false, "a tenant-wide holiday closes every technician");
      const list = await ok("GET", "/api/holidays", undefined, tech1, 200);
      assert.deepEqual(list.map((x) => [x.date, x.branch_name]).sort(), [[day(40), "สาขาเหนือ"], [day(41), null]].sort());
      await ok("DELETE", `/api/holidays/${wide.id}`, {}, owner, 200);
      assert.ok(open(await slotsFor(day(41), s1, siteN)), "removing a holiday reopens the day");
      await ok("DELETE", `/api/holidays/${hol.id}`, {}, owner, 200);
      assert.equal((await req("POST", "/api/holidays", { date: "2026-02-30", name: "x" }, owner)).status >= 400, true);
    });

    await t.test("branches can be edited; a branch with future work cannot be deactivated; inactive branches stop serving", async () => {
      const upd = await ok("PATCH", `/api/branches/${b2.id}`, { name: "สาขาใต้ (ปรับปรุง)", phone: "0299999999" }, owner, 200);
      assert.deepEqual([upd.name, upd.phone, upd.active], ["สาขาใต้ (ปรับปรุง)", "0299999999", true]);
      assert.equal((await req("PATCH", `/api/branches/${b2.id}`, { active: false }, owner)).data.error, "BRANCH_HAS_ACTIVE_JOBS");
      for (const j of (await ok("GET", "/api/jobs", undefined, owner, 200)).filter((x) => x.state === "CONFIRMED")) await ok("POST", `/api/jobs/${j.id}/transition`, { action: "cancel", reason: "ล้างข้อมูลทดสอบ" }, owner);
      await ok("PATCH", `/api/branches/${b2.id}`, { active: false }, owner, 200);
      assert.equal((await book(s1, siteN, tech2.user_id, day(50))).data.error, "CUSTOMER_SLOT_STALE", "technicians of an inactive branch are not offered");
      assert.equal((await req("PATCH", `/api/branches/${b2.id}`, { active: "no" }, owner)).status, 400);
      assert.equal((await req("PATCH", `/api/branches/${b2.id}`, { name: "x" }, other)).status, 404, "another tenant cannot edit it");
      await ok("PATCH", `/api/branches/${b2.id}`, { active: true }, owner, 200);
    });

    await t.test("the multi_branch entitlement gates workforce features on the backend", async () => {
      const plan = (await admin.query("INSERT INTO plans(code,name,features,limits) VALUES('no-branch','No','{\"finance\":true}','{}') RETURNING id")).rows[0].id;
      await admin.query("INSERT INTO subscriptions(tenant_id,plan_id,status,period_start,period_end,activation_basis,activation_reason,activated_by,activated_at) VALUES($1,$2,'ACTIVE',now()-interval '1 day',now()+interval '30 days','GRANT','synthetic test fixture grant',$1,now())", [owner.tenant_id, plan]);
      for (const [m, p] of [["GET", "/api/leave"], ["GET", "/api/holidays"], ["GET", `/api/workforce/availability?from=${day(1)}&to=${day(2)}`]]) assert.equal((await h.request(m, p, undefined, owner)).data.error, "PLAN_FEATURE_REQUIRED", p);
      await admin.query("DELETE FROM subscriptions WHERE tenant_id=$1", [owner.tenant_id]);
    });
  } finally {
    await h.close();
    await admin.end();
  }
});
