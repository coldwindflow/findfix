"use strict";
// M04 Phase C: skills, certifications and their enforcement inside the real scheduling engine; teams, workload, evidence, membership history.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("workforce: skill-based eligibility is enforced by the scheduling engine; certifications are manually verified and expire", async (t) => {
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
    const owner = await h.register("wf"), other = await h.register("wf2");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const gas = await ok("POST", "/api/services", { name: "ซ่อมระบบแก๊ส", price_satang: 90000, first_min: 60, additional_min: 30 }, owner);
    const wash = await ok("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
    const mk = async (suffix) => {
      const u = await h.invite(owner, "technician", suffix);
      await ok("POST", "/api/technicians", { user_id: u.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [gas.id, wash.id] }, owner);
      return u;
    };
    const t1 = await mk("wt1"), t2 = await mk("wt2");
    const dispatcher = await h.invite(owner, "dispatcher", "wd"), accountant = await h.invite(owner, "accountant", "wa");
    const login = await h.invite(owner, "customer", "wc");
    const customer = await ok("POST", "/api/customers", { user_id: login.user_id, name: "ลูกค้า" }, owner);
    const site = await ok("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: customer.id }, owner);
    const gasItems = [{ service_id: gas.id, quantity: 1 }], washItems = [{ service_id: wash.id, quantity: 1 }];
    const slots = async (items, date = day(4)) => (await ok("POST", "/api/availability", { date, items }, owner)).slots.length;
    let skill, cert;

    await t.test("catalog and profiles: role limited, validated, tenant scoped", async () => {
      skill = await ok("POST", "/api/skills", { code: "gas", name: "งานระบบแก๊ส" }, owner);
      assert.equal((await req("POST", "/api/skills", { code: "gas", name: "ซ้ำ" }, owner)).status, 409);
      assert.equal((await req("POST", "/api/skills", { code: "Bad Code", name: "x" }, owner)).status, 400);
      assert.equal((await req("POST", "/api/skills", { code: "x1", name: "x" }, dispatcher)).status, 403);
      await ok("PUT", `/api/skills/technician/${t1.user_id}`, { skills: [{ skill_id: skill.id, level: 3 }] }, owner, 200);
      await ok("PUT", `/api/skills/technician/${t2.user_id}`, { skills: [{ skill_id: skill.id, level: 2 }] }, owner, 200);
      assert.equal((await req("PUT", `/api/skills/technician/${t1.user_id}`, { skills: [{ skill_id: skill.id, level: 6 }] }, owner)).status, 400);
      assert.equal((await ok("GET", `/api/skills/technician/${t1.user_id}`, undefined, t1, 200))[0].level, 3, "a technician reads their own profile");
      assert.equal((await req("GET", `/api/skills/technician/${t1.user_id}`, undefined, t2)).status, 403, "but not a colleague's");
      assert.deepEqual((await h.tenantTx(other, (c) => c.query("SELECT (SELECT count(*) FROM skills)::int a,(SELECT count(*) FROM technician_skills)::int b"))).rows[0], { a: 0, b: 0 });
    });

    await t.test("with no requirement every technician offers the service; with one, the engine filters by verified skill level", async () => {
      const before = await slots(gasItems);
      assert.ok(before > 10);
      await ok("PUT", `/api/skills/service/${gas.id}`, { requirements: [{ skill_id: skill.id, min_level: 3, require_certified: true }] }, owner, 200);
      assert.equal(await slots(gasItems), 0, "skill level 3 exists but no verified certification yet: nobody is eligible");
      assert.equal(await slots(washItems), before, "other services are unaffected");
      const gaps = await ok("GET", `/api/team-insights/eligibility?service_id=${gas.id}`, undefined, dispatcher, 200);
      assert.deepEqual(gaps.map((g) => g.eligible), [false, false]);
      assert.equal(gaps[0].gaps[0].require_certified, true);
    });

    await t.test("certification lifecycle: submitted by the technician, verified by staff only, never self-verified; expiry removes eligibility", async () => {
      const submitted = await ok("POST", "/api/certifications", { skill_id: skill.id, name: "ใบรับรองช่างแก๊ส (ข้อมูลทดสอบ)", issuer: "Synthetic body", certificate_no: "SYN-1", issued_on: day(-30), expires_on: day(300) }, t1);
      assert.equal(submitted.status, "PENDING");
      assert.equal(await slots(gasItems), 0, "a pending certificate does not count");
      assert.equal((await req("POST", `/api/certifications/${submitted.id}/review`, { decision: "VERIFIED", note: "x" }, t1)).status, 403, "technicians cannot verify");
      assert.equal((await req("POST", `/api/certifications/${submitted.id}/review`, { decision: "VERIFIED", note: "x" }, dispatcher)).status, 403);
      assert.equal((await req("POST", `/api/certifications/${submitted.id}/review`, { decision: "MAYBE", note: "x" }, owner)).status, 400);
      assert.equal((await req("POST", "/api/certifications", { technician_id: t2.user_id, name: "x" }, t1)).data.name === undefined, true);
      const forT2 = (await h.request("GET", "/api/certifications", undefined, t1)).data;
      assert.equal(forT2.every((c) => c.technician_id === t1.user_id), true, "a technician only sees their own certificates");
      const v = await ok("POST", `/api/certifications/${submitted.id}/review`, { decision: "VERIFIED", note: "ตรวจเอกสารต้นฉบับ (ทดสอบ)" }, owner);
      assert.equal(v.status, "VERIFIED");
      cert = submitted;
      const row = (await admin.query("SELECT verification_method,reviewed_by FROM technician_certifications WHERE id=$1", [cert.id])).rows[0];
      assert.deepEqual([row.verification_method, row.reviewed_by], ["MANUAL_REVIEW", owner.user_id]);
      const gasSlots = await slots(gasItems);
      assert.ok(gasSlots > 10, "technician 1 is now eligible (level 3 + verified)");
      // technician 2 is level 2: never eligible; booking them explicitly is refused by the same engine
      const q = await ok("POST", "/api/availability", { date: day(4), items: gasItems }, owner);
      const bad = await req("POST", "/api/jobs", { date: day(4), minute: q.slots[0].minute, site_id: site.id, customer_id: customer.id, items: gasItems, technician_id: t2.user_id, quote_fingerprint: q.quote_fingerprint }, owner);
      assert.equal(bad.status, 409);
      const good = await req("POST", "/api/jobs", { date: day(4), minute: q.slots[0].minute, site_id: site.id, customer_id: customer.id, items: gasItems, technician_id: t1.user_id, quote_fingerprint: q.quote_fingerprint }, owner);
      assert.equal(good.status, 201, JSON.stringify(good.data));
      assert.equal(good.data.technician_id, t1.user_id);
      // an expired certificate is reported as EXPIRED and stops eligibility for later dates
      await admin.query("UPDATE technician_certifications SET expires_on=$2 WHERE id=$1", [cert.id, day(3)]).catch(() => {});
      assert.equal((await admin.query("SELECT expires_on::text FROM technician_certifications WHERE id=$1", [cert.id])).rows[0].expires_on, day(300), "certificate data is immutable after submission (database trigger)");
    });

    await t.test("revocation removes eligibility immediately; final states hold", async () => {
      await ok("POST", `/api/certifications/${cert.id}/review`, { decision: "REVOKED", note: "เพิกถอน (ทดสอบ)" }, owner);
      assert.equal(await slots(gasItems, day(9)), 0);
      assert.equal((await req("POST", `/api/certifications/${cert.id}/review`, { decision: "VERIFIED", note: "x" }, owner)).data.error, "CERTIFICATION_STATE_INVALID");
      await assert.rejects(admin.query("UPDATE technician_certifications SET status='VERIFIED',verification_method='MANUAL_REVIEW' WHERE id=$1", [cert.id]), (e) => e.message === "CERTIFICATION_STATE_FINAL");
      await assert.rejects(admin.query("DELETE FROM technician_certifications WHERE id=$1", [cert.id]), (e) => e.message === "HISTORY_IMMUTABLE");
      assert.equal((await ok("GET", `/api/certifications?technician_id=${t1.user_id}`, undefined, owner, 200)).find((c) => c.id === cert.id).status, "REVOKED");
    });

    await t.test("expired certificates read as EXPIRED and do not qualify", async () => {
      const c2 = await ok("POST", "/api/certifications", { technician_id: t2.user_id, skill_id: skill.id, name: "ใบรับรองสั้น", issued_on: day(-40), expires_on: day(2) }, owner);
      await ok("POST", `/api/certifications/${c2.id}/review`, { decision: "VERIFIED", note: "ทดสอบ" }, owner);
      await ok("PUT", `/api/skills/technician/${t2.user_id}`, { skills: [{ skill_id: skill.id, level: 4 }] }, owner, 200);
      assert.ok((await slots(gasItems, day(1))) > 10, "valid until its expiry date");
      assert.equal(await slots(gasItems, day(6)), 0, "not valid on a later date: the engine checks expiry on the booking day");
      await admin.query("ALTER TABLE technician_certifications DISABLE TRIGGER certifications_guard");
      await admin.query("UPDATE technician_certifications SET expires_on=$2 WHERE id=$1", [c2.id, day(-1)]);
      await admin.query("ALTER TABLE technician_certifications ENABLE TRIGGER certifications_guard");
      assert.equal((await ok("GET", `/api/certifications?technician_id=${t2.user_id}`, undefined, owner, 200))[0].status, "EXPIRED");
    });

    await t.test("teams: capabilities are derived from members' skills; workload and performance are factual", async () => {
      const team = await ok("POST", "/api/teams", { name: "ทีมแก๊ส", branch_id: branch.id, lead_technician_id: t1.user_id }, owner);
      await ok("PUT", `/api/teams/${team.id}/members`, { technician_ids: [t1.user_id, t2.user_id] }, owner, 200);
      const cap = await ok("GET", `/api/teams/${team.id}/capabilities`, undefined, dispatcher, 200);
      assert.deepEqual([cap.skills[0].best_level, cap.skills[0].members_with_skill], [4, 2]);
      assert.deepEqual(cap.deliverable_services.map((s) => s.name), ["ล้างแอร์"], "the gas service needs a certified level-3 member; none is valid now");
      const load = await ok("GET", `/api/team-insights/workload?from=${day(0)}&to=${day(6)}`, undefined, dispatcher, 200);
      const l1 = load.rows.find((r) => r.technician_id === t1.user_id);
      assert.deepEqual([l1.jobs, l1.booked_minutes, l1.available_minutes], [1, 60, 7 * 720], "one 60-minute job against seven 12-hour days");
      assert.equal(l1.utilization_bp, Math.round((60 * 10000) / (7 * 720)));
      const perf = await ok("GET", `/api/team-insights/performance?from=${day(0)}&to=${day(30)}`, undefined, owner, 200);
      assert.deepEqual([perf.rows.find((r) => r.technician_id === t1.user_id).assigned, perf.rows.find((r) => r.technician_id === t2.user_id).assigned], [1, 0]);
      assert.equal((await req("GET", `/api/team-insights/workload?from=${day(0)}&to=${day(200)}`, undefined, owner)).status, 400);
      assert.equal((await req("GET", `/api/team-insights/performance?from=${day(0)}&to=${day(1)}`, undefined, t1)).status, 403);
    });

    await t.test("membership lifecycle is recorded and append-only", async () => {
      await ok("PATCH", `/api/members/${t2.user_id}`, { active: false }, owner, 200);
      await ok("PATCH", `/api/members/${t2.user_id}`, { active: true }, owner, 200);
      const ev = await ok("GET", `/api/membership-events?user_id=${t2.user_id}`, undefined, owner, 200);
      assert.deepEqual(ev.map((e) => e.event), ["REACTIVATED", "SUSPENDED", "JOINED"]);
      assert.equal(ev[0].actor_id, owner.user_id);
      await assert.rejects(admin.query("UPDATE membership_events SET event='JOINED'"), (e) => e.message === "HISTORY_IMMUTABLE");
      assert.equal((await req("GET", "/api/membership-events", undefined, dispatcher)).status, 403);
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
