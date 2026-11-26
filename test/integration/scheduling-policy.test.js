"use strict";
// M01-R1: tenant-owned business hours and flexible scheduling — real PostgreSQL + HTTP API.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const all = (rule) => Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((i) => ["w" + i, rule]));
const OT = { finish: false, start: false, emergency: false, max: 0, approval: false, admin: false, fee: 0, buffer: "urgent" };
const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

test("tenant-owned scheduling policy on real tenants: hours, overnight, OT, approval, protection, races, isolation, timezone, persistence", async (t) => {
  let h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s, hd = {}) => h.request(m, p, b, s, hd);
  const ok = async (m, p, b, s, status = 201, hd = {}) => {
    const r = await req(m, p, b, s, hd);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const key = () => ({ "Idempotency-Key": randomUUID() });
  async function save(s, policy, extra = {}) {
    const cur = await ok("GET", "/api/scheduling-policy", undefined, s, 200);
    const prev = await ok("POST", "/api/scheduling-policy/preview", { version: cur.version, policy, ...extra }, s);
    const saved = await ok("POST", "/api/scheduling-policy/save", { version: cur.version, policy, receipt: prev.receipt }, s);
    return { prev, saved };
  }
  const policy = (layers = {}, ot = {}, teams = {}) => ({ layers, teams, ot: { ...OT, ...ot } });
  // Fixture isolation: this file creates many synthetic businesses from one loopback IP. Clear the
  // per-IP auth throttle counters in the disposable test database; throttling itself is asserted below.
  const resetThrottle = () => admin.query("DELETE FROM auth_limits");
  async function business(suffix, { work_start = 540, work_end = 1080, techs = 1, first_min = 120 } = {}) {
    await resetThrottle();
    const owner = await h.register(suffix);
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await ok("POST", "/api/services", { name: "Service " + suffix, price_satang: 100000, first_min, additional_min: 60 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "Branch " + suffix, address: "Synthetic" }, owner);
    const team = [];
    for (let i = 0; i < techs; i++) {
      const tech = await h.invite(owner, "technician", `${suffix}-t${i}`);
      await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start, work_end, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
      team.push(tech);
    }
    const customer = await h.invite(owner, "customer", `${suffix}-c`);
    const profile = await ok("POST", "/api/customer-profile", { name: "Customer " + suffix }, customer);
    const site = await ok("POST", "/api/sites", { name: "Site " + suffix, address: "Synthetic" }, customer);
    return { owner, svc, branch, team, customer, profile, site, items: [{ service_id: svc.id, quantity: 1 }] };
  }
  const slots = async (b, date, extra = {}, s = b.owner) => (await ok("POST", "/api/availability", { date, items: b.items, ...extra }, s)).slots;
  const starts = async (b, date, extra, s) => (await slots(b, date, extra, s)).map((x) => x.start);
  const book = (b, date, minute, extra = {}) =>
    req("POST", "/api/jobs", { date, minute, site_id: b.site.id, customer_id: b.profile.id, items: b.items, ...extra }, b.owner, key());
  try {
    const A = await business("pa"), B = await business("pb");
    const D = day(3), N = day(4);

    await t.test("default: strict window fit, last 120-min start 16:00, exact boundary completion", async () => {
      const s = await starts(A, D);
      assert.equal(s.at(-1), "16:00");
      assert.ok(!s.includes("16:30"));
      assert.equal((await book(A, D, 990)).data.error, "CUSTOMER_SLOT_STALE");
      const job = await book(A, D, 960);
      assert.equal(job.status, 201, JSON.stringify(job.data));
      const end = (await admin.query("SELECT to_char((start_at+duration_min*interval '1 minute') AT TIME ZONE 'Asia/Bangkok','HH24:MI') AS e FROM jobs WHERE id=$1", [job.data.id])).rows[0].e;
      assert.equal(end, "18:00");
      await ok("POST", `/api/jobs/${job.data.id}/transition`, { action: "cancel", reason: "cleanup" }, A.owner, 201, key());
    });

    await t.test("policy validation, authorization and foreign references", async () => {
      const cur = await ok("GET", "/api/scheduling-policy", undefined, A.owner, 200);
      assert.equal(cur.version, 0);
      for (const s of [A.team[0], A.customer]) assert.equal((await req("GET", "/api/scheduling-policy", undefined, s)).status, 403);
      const disp = await h.invite(A.owner, "dispatcher", "pa-disp");
      assert.equal((await req("POST", "/api/scheduling-policy/preview", { version: 0, policy: policy() }, disp)).status, 403);
      assert.equal((await req("POST", "/api/scheduling-policy/preview", { version: 0, policy: policy({ tenant: { w1: { regular: [[600, 500]], overtime: [] } } }) }, A.owner)).data.error, "INVALID_WORK_WINDOW");
      assert.equal((await req("POST", "/api/scheduling-policy/preview", { version: 0, policy: policy({ ["tech:" + B.team[0].user_id]: { w1: { regular: [[0, 60]], overtime: [] } } }) }, A.owner)).data.error, "INVALID_SCHEDULE_REFERENCE");
      assert.equal((await req("POST", "/api/scheduling-policy/preview", { version: 0, policy: policy({ ["branch:" + B.branch.id]: {} }) }, A.owner)).data.error, "INVALID_SCHEDULE_REFERENCE");
      const prev = await ok("POST", "/api/scheduling-policy/preview", { version: 0, policy: policy() }, A.owner);
      assert.equal((await req("POST", "/api/scheduling-policy/save", { version: 0, policy: policy(), receipt: "forged" }, A.owner)).data.error, "PREVIEW_CHANGED");
      assert.equal((await req("POST", "/api/scheduling-policy/save", { version: 0, policy: policy({}, { finish: true, max: 60 }), receipt: prev.receipt }, A.owner)).data.error, "PREVIEW_CHANGED");
    });

    await t.test("overnight shift 20:00-06:00 with 24h technicians: last start 04:00 next day; tenants keep independent policies", async () => {
      const C = await business("pc", { work_start: 0, work_end: 1440 });
      await save(C.owner, policy({ tenant: all({ regular: [[1200, 1800]], overtime: [] }) }));
      const d = await starts(C, D), n = await starts(C, N);
      // D itself: the previous night spills into 00:00-06:00 (last start 04:00), then the new shift opens at 20:00.
      assert.ok(d.includes("04:00") && !d.includes("04:30") && !d.includes("19:30") && d.includes("20:00") && !d.includes("12:00"), d.join(","));
      assert.ok(n.includes("04:00") && !n.includes("04:30") && !n.includes("12:00"));
      assert.equal((await book(C, N, 270)).data.error, "CUSTOMER_SLOT_STALE");
      const at4 = await book(C, N, 240);
      assert.equal(at4.status, 201, JSON.stringify(at4.data));
      await ok("POST", `/api/jobs/${at4.data.id}/transition`, { action: "cancel", reason: "cleanup" }, C.owner, 201, key());
      // Tenant B still uses its own (default) hours.
      assert.equal((await starts(B, D))[0], "09:00");
      // Cross-midnight collision: 23:00 + 180 min + 30 buffer blocks the same technician until 02:30.
      const late = await book(C, D, 1380, { items: [{ service_id: C.svc.id, quantity: 2 }] });
      assert.equal(late.status, 201, JSON.stringify(late.data));
      assert.equal((await book(C, N, 60)).data.error, "CUSTOMER_SLOT_STALE");
      assert.equal((await book(C, N, 150)).status, 201);
      const overlaps = (await admin.query(`SELECT count(*)::int n FROM allocations x JOIN allocations y ON x.technician_id=y.technician_id AND x.job_id<y.job_id
        AND x.active AND y.active AND tstzrange(x.start_at,x.busy_end_at,'[)') && tstzrange(y.start_at,y.busy_end_at,'[)') WHERE x.tenant_id=$1`, [C.owner.tenant_id])).rows[0].n;
      assert.equal(overlaps, 0);
    });

    await t.test("24-hour business, lunch break and multiple windows", async () => {
      const E = await business("pe", { work_start: 0, work_end: 1440, first_min: 60 });
      await save(E.owner, policy({ tenant: all({ regular: [[0, 1440]], overtime: [] }) }));
      assert.equal((await starts(E, D)).length, 48);
      await save(E.owner, policy({ tenant: all({ regular: [[480, 720], [780, 1080]], overtime: [] }) }));
      const s = await starts(E, D);
      assert.ok(s.includes("11:00") && !s.includes("11:30") && !s.includes("12:00") && s.includes("13:00") && s.at(-1) === "17:00");
    });

    await t.test("branch, team, technician and service schedules; holiday and technician leave", async () => {
      const F = await business("pf", { work_start: 360, work_end: 1320, techs: 2, first_min: 60 });
      const [t0, t1] = F.team.map((x) => x.user_id);
      const teamId = randomUUID();
      const base = { tenant: all({ regular: [[360, 1320]], overtime: [] }) };
      await save(F.owner, policy({ ...base, ["branch:" + F.branch.id]: all({ regular: [[480, 1200]], overtime: [] }) }));
      let s = await starts(F, D);
      assert.equal(s[0], "08:00");
      assert.equal(s.at(-1), "19:00");
      await save(F.owner, policy({ ...base, ["team:" + teamId]: all({ regular: [[600, 900]], overtime: [] }), ["tech:" + t1]: all({ regular: [[600, 900]], overtime: [] }) }, {}, { [teamId]: { name: "Morning", members: [t0] } }));
      s = await starts(F, D);
      assert.equal(s[0], "10:00");
      assert.equal(s.at(-1), "14:00");
      await save(F.owner, policy({ ...base, ["service:" + F.svc.id]: all({ regular: [[540, 720]], overtime: [] }) }));
      s = await starts(F, D);
      assert.equal(s[0], "09:00");
      assert.equal(s.at(-1), "11:00");
      await save(F.owner, policy({ ...base, tenant: { ...base.tenant, [D]: { regular: [], overtime: [] } } }));
      assert.equal((await starts(F, D)).length, 0, "tenant holiday");
      assert.ok((await starts(F, N)).length > 0);
      await save(F.owner, policy({ ...base, ["tech:" + t0]: { [D]: { regular: [], overtime: [] } }, ["tech:" + t1]: { [D]: { regular: [], overtime: [] } } }));
      assert.equal((await starts(F, D)).length, 0, "technician leave");
      const jobT1 = await book(F, N, 600, { technician_id: t1 });
      assert.equal(jobT1.status, 201);
    });

    await t.test("overtime: disabled, finish-late with configured fee, start-in-OT, emergency and quote integrity", async () => {
      const G = await business("pg", { work_start: 540, work_end: 1200 });
      const layers = { tenant: all({ regular: [[540, 1080]], overtime: [[1080, 1200]] }) };
      await save(G.owner, policy(layers));
      assert.equal((await starts(G, D)).at(-1), "16:00", "OT disabled");
      await save(G.owner, policy(layers, { finish: true, max: 120, fee: 30000 }));
      let s = await slots(G, D);
      // 17:30 + 120 min ends 19:30: 90 OT minutes within the 120-minute maximum and the 20:00 OT window.
      assert.equal(s.at(-1).start, "17:30");
      assert.equal(s.find((x) => x.start === "17:00").after_hours_satang, 30000);
      assert.equal(s.find((x) => x.start === "16:00").after_hours_satang, undefined);
      const cs = await ok("POST", "/api/availability", { date: D, items: G.items }, G.customer);
      const body = { date: D, minute: 1020, site_id: G.site.id, items: G.items, quote_fingerprint: cs.quote_fingerprint };
      assert.equal((await req("POST", "/api/jobs", body, G.customer, key())).data.error, "AFTER_HOURS_QUOTE_CHANGED");
      const job = await req("POST", "/api/jobs", { ...body, after_hours_satang: 30000 }, G.customer, key());
      assert.equal(job.status, 201, JSON.stringify(job.data));
      assert.equal(job.data.price_satang, 130000);
      assert.equal(job.data.after_hours_satang, 30000);
      assert.ok(!(await starts(G, D)).includes("18:30"), "finish-late does not allow OT starts");
      await save(G.owner, policy(layers, { start: true, max: 120 }));
      assert.ok((await starts(G, N)).includes("18:00"));
      await save(G.owner, policy(layers, { emergency: true, max: 120, buffer: "never" }));
      assert.ok(!(await starts(G, N)).includes("18:00"), "emergency does not open scheduled OT");
      await ok("POST", "/api/technicians/ready", { ready: true }, G.team[0]);
      const urgent = await starts(G, N, { mode: "urgent", site_id: G.site.id });
      assert.ok(urgent.includes("18:00") && !urgent.includes("18:30"), "urgent OT start incl. buffer: " + urgent.slice(-4));
    });

    await t.test("change quote into overtime states the fee explicitly; policy drift is refused, never silently charged", async () => {
      const Q = await business("pq", { work_start: 540, work_end: 1200 });
      const layers = { tenant: all({ regular: [[540, 1080]], overtime: [[1080, 1200]] }) };
      await save(Q.owner, policy(layers, { finish: true, max: 120, fee: 30000 }));
      const tech = Q.team[0];
      const job = await book(Q, D, 960);
      assert.equal(job.status, 201, JSON.stringify(job.data));
      assert.equal(job.data.after_hours_satang, 0);
      h.setTime(job.data.start_at);
      for (const action of ["accept_assignment", "travel"]) await ok("POST", `/api/jobs/${job.data.id}/transition`, { action }, tech, 201, key());
      await ok("POST", `/api/jobs/${job.data.id}/transition`, { action: "acknowledge_arrival" }, Q.customer, 201, key());
      await ok("POST", `/api/jobs/${job.data.id}/transition`, { action: "checkin" }, tech, 201, key());
      const beyond = await req("POST", `/api/jobs/${job.data.id}/quotes`, { reason: "too long", delta_satang: 1000, extra_min: 180 }, tech, key());
      assert.equal(beyond.data.error, "QUOTE_OUTSIDE_SCHEDULE");
      const quote = await ok("POST", `/api/jobs/${job.data.id}/quotes`, { reason: "extra part", delta_satang: 20000, extra_min: 60 }, tech, 201, key());
      assert.equal(quote.after_hours_change_satang, 30000, "after-hours fee shown on the quote");
      const view = await ok("GET", `/api/jobs/${job.data.id}`, undefined, Q.customer, 200);
      assert.equal(view.quotes.at(-1).after_hours_change_satang, 30000);
      const applied = await ok("POST", `/api/jobs/${job.data.id}/quotes/${quote.id}/decision`, { accept: true }, Q.customer, 201, key());
      assert.equal(applied.status, "APPLIED");
      let row = (await admin.query("SELECT price_satang,after_hours_satang,duration_min FROM jobs WHERE id=$1", [job.data.id])).rows[0];
      assert.deepEqual(row, { price_satang: 100000 + 20000 + 30000, after_hours_satang: 30000, duration_min: 180 });
      // A second extension proposed under the old fee, then the policy fee changes: acceptance is refused.
      const q2 = await ok("POST", `/api/jobs/${job.data.id}/quotes`, { reason: "more", delta_satang: 5000, extra_min: 30 }, tech, 201, key());
      assert.equal(q2.after_hours_change_satang, 0, "already in overtime at the booked fee");
      await save(Q.owner, policy(layers, { finish: true, max: 120, fee: 45000 }));
      const drift = await req("POST", `/api/jobs/${job.data.id}/quotes/${q2.id}/decision`, { accept: true }, Q.customer, key());
      assert.equal(drift.data.error, "AFTER_HOURS_QUOTE_CHANGED");
      row = (await admin.query("SELECT price_satang,after_hours_satang FROM jobs WHERE id=$1", [job.data.id])).rows[0];
      assert.deepEqual(row, { price_satang: 150000, after_hours_satang: 30000 }, "price unchanged on refusal");
      assert.equal((await ok("POST", `/api/jobs/${job.data.id}/quotes/${q2.id}/decision`, { accept: false }, Q.customer, 201, key())).status, "DECLINED");
      // Parts-only quote: no schedule change, booked fee snapshot kept despite the new policy fee.
      const q3 = await ok("POST", `/api/jobs/${job.data.id}/quotes`, { reason: "part", delta_satang: 7000, extra_min: 0 }, tech, 201, key());
      await ok("POST", `/api/jobs/${job.data.id}/quotes/${q3.id}/decision`, { accept: true }, Q.customer, 201, key());
      row = (await admin.query("SELECT price_satang,after_hours_satang,duration_min FROM jobs WHERE id=$1", [job.data.id])).rows[0];
      assert.deepEqual(row, { price_satang: 157000, after_hours_satang: 30000, duration_min: 180 });
      h.setTime(null);
    });

    await t.test("overtime approval: only authorized roles, flag changes owner-only, approval enables the slot", async () => {
      const H = await business("ph", { work_start: 540, work_end: 1200 });
      const adminUser = await h.invite(H.owner, "admin", "ph-admin"), disp = await h.invite(H.owner, "dispatcher", "ph-disp");
      const layers = { tenant: all({ regular: [[540, 1080]], overtime: [[1080, 1200]] }) };
      const { saved } = await save(H.owner, policy(layers, { finish: true, max: 120, approval: true }));
      assert.ok(!(await starts(H, D)).includes("17:00"));
      const tech = H.team[0].user_id;
      const approve = (s) => req("POST", "/api/scheduling-policy/approve", { version: saved.version, technician_id: tech, date: D, reason: "Approved overtime" }, s);
      assert.equal((await approve(disp)).status, 403);
      assert.equal((await approve(adminUser)).data.error, "OVERTIME_APPROVAL_FORBIDDEN");
      assert.equal((await approve(H.team[0])).status, 403);
      const cur = await ok("GET", "/api/scheduling-policy", undefined, adminUser, 200);
      const esc = await req("POST", "/api/scheduling-policy/preview", { version: cur.version, policy: policy(layers, { finish: true, max: 120, approval: true, admin: true }) }, adminUser);
      assert.equal(esc.data.error, "OWNER_APPROVAL_POLICY_REQUIRED");
      assert.equal((await req("POST", "/api/scheduling-policy/approve", { version: saved.version, technician_id: B.team[0].user_id, date: D, reason: "x" }, H.owner)).status >= 400, true, "foreign technician");
      assert.equal((await approve(H.owner)).status, 201);
      assert.ok((await starts(H, D)).includes("17:00"));
      assert.ok(!(await starts(H, N)).includes("17:00"), "approval is per date");
      const audit = (await admin.query("SELECT count(*)::int n FROM audit_log WHERE tenant_id=$1 AND action='schedule.overtime_approved'", [H.owner.tenant_id])).rows[0].n;
      assert.equal(audit, 1);
    });

    await t.test("existing bookings are protected: preview lists impact, save keeps job, manager attention audited", async () => {
      const job = await book(A, N, 960);
      assert.equal(job.status, 201);
      const shrink = policy({ tenant: all({ regular: [[540, 1020]], overtime: [] }) });
      const cur = await ok("GET", "/api/scheduling-policy", undefined, A.owner, 200);
      const prev = await ok("POST", "/api/scheduling-policy/preview", { version: cur.version, policy: shrink, date: N, service_id: A.svc.id }, A.owner);
      const dbg = (await admin.query("SELECT id,state,to_char(start_at AT TIME ZONE 'Asia/Bangkok','YYYY-MM-DD HH24:MI') l,duration_min FROM jobs WHERE id=ANY($1::uuid[])", [prev.conflicts.map((c) => c.id)])).rows;
      assert.deepEqual(prev.conflicts.map((c) => c.id), [job.data.id], JSON.stringify(dbg));
      // Draft 09:00-17:00 → 15:00 would fit the window, but the existing 16:00 job (CWF conservative collision boundary) blocks 13:30+.
      assert.equal(prev.slots.at(-1), "13:00", "preview shows customer-bookable starts under the draft");
      await ok("POST", "/api/scheduling-policy/save", { version: cur.version, policy: shrink, receipt: prev.receipt }, A.owner);
      const row = (await admin.query("SELECT j.state,j.start_at,a.active FROM jobs j JOIN allocations a ON a.job_id=j.id WHERE j.id=$1", [job.data.id])).rows[0];
      assert.equal(row.state, "CONFIRMED");
      assert.equal(row.active, true);
      assert.equal(+row.start_at, +new Date(job.data.start_at));
      const flagged = (await ok("GET", "/api/scheduling-policy", undefined, A.owner, 200)).conflicts.map((c) => c.id);
      assert.deepEqual(flagged, [job.data.id]);
      const events = (await admin.query("SELECT action FROM audit_log WHERE tenant_id=$1 AND action LIKE 'schedule.%' ORDER BY created_at", [A.owner.tenant_id])).rows.map((r) => r.action);
      assert.ok(events.includes("schedule.policy_changed") && events.includes("schedule.manager_attention"));
      const outbox = (await admin.query("SELECT count(*)::int n FROM outbox WHERE tenant_id=$1 AND event_type='schedule.manager_attention'", [A.owner.tenant_id])).rows[0].n;
      assert.equal(outbox, 1);
      // New policy applies to changes: rescheduling into the removed hour is refused.
      const r = await req("POST", `/api/jobs/${job.data.id}/reschedule`, { date: N, minute: 990, reason: "late" }, A.owner, key());
      assert.equal(r.data.error, "CUSTOMER_SLOT_STALE");
      await ok("POST", `/api/jobs/${job.data.id}/transition`, { action: "cancel", reason: "cleanup" }, A.owner, 201, key());
    });

    await t.test("races: policy save vs booking and concurrent policy saves never both win against each other", async () => {
      const K = await business("pk");
      const closing = policy({ tenant: all({ regular: [[540, 900]], overtime: [] }) });
      for (let i = 0; i < 4; i++) {
        const date = day(10 + i);
        const cur = await ok("GET", "/api/scheduling-policy", undefined, K.owner, 200);
        const prev = await ok("POST", "/api/scheduling-policy/preview", { version: cur.version, policy: i % 2 ? closing : policy() }, K.owner);
        const [saved, booked] = await Promise.all([
          req("POST", "/api/scheduling-policy/save", { version: cur.version, policy: i % 2 ? closing : policy(), receipt: prev.receipt }, K.owner),
          book(K, date, 960),
        ]);
        if (i % 2) {
          assert.ok(!(saved.status === 201 && booked.status === 201), `both won: ${saved.data.error} ${booked.data.error}`);
          assert.ok(saved.status === 201 || saved.data.error === "PREVIEW_CHANGED");
        }
        if (booked.status === 201) await ok("POST", `/api/jobs/${booked.data.id}/transition`, { action: "cancel", reason: "cleanup" }, K.owner, 201, key());
      }
      const cur = await ok("GET", "/api/scheduling-policy", undefined, K.owner, 200);
      const p1 = await ok("POST", "/api/scheduling-policy/preview", { version: cur.version, policy: policy() }, K.owner);
      const p2 = await ok("POST", "/api/scheduling-policy/preview", { version: cur.version, policy: closing }, K.owner);
      const both = await Promise.all([
        req("POST", "/api/scheduling-policy/save", { version: cur.version, policy: policy(), receipt: p1.receipt }, K.owner),
        req("POST", "/api/scheduling-policy/save", { version: cur.version, policy: closing, receipt: p2.receipt }, K.owner),
      ]);
      assert.deepEqual(both.map((x) => x.status).sort(), [201, 409]);
    });

    await t.test("cross-tenant shared technician: overnight booking in A blocks B after midnight", async () => {
      const X = await business("px", { work_start: 0, work_end: 1440, techs: 0 });
      const Y = await business("py", { work_start: 0, work_end: 1440, techs: 0 });
      const sx = await h.invite(X.owner, "technician", "shared-night"), sy = await h.invite(Y.owner, "technician", "shared-night");
      assert.equal(sx.user_id, sy.user_id);
      for (const [T, s] of [[X, sx], [Y, sy]])
        await ok("POST", "/api/technicians", { user_id: s.user_id, branch_id: T.branch.id, visible: true, work_start: 0, work_end: 1440, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [T.svc.id] }, T.owner);
      await save(X.owner, policy({ tenant: all({ regular: [[1200, 1800]], overtime: [] }) }));
      await save(Y.owner, policy({ tenant: all({ regular: [[0, 1440]], overtime: [] }) }));
      assert.equal((await book(X, D, 1380)).status, 201);
      const blocked = await book(Y, N, 0);
      assert.equal(blocked.data.error, "CUSTOMER_SLOT_STALE");
      assert.deepEqual(Object.keys(blocked.data), ["error"]);
      assert.ok(!(await starts(Y, N)).includes("00:30"));
      assert.ok((await starts(Y, N)).includes("01:30"), "free after 23:00+120+30");
      const parallel = await Promise.all([book(X, day(6), 1380), book(Y, day(7), 0)]);
      assert.equal(parallel.filter((x) => x.status === 201).length, 1, JSON.stringify(parallel.map((x) => x.data.error)));
    });

    await t.test("tenant timezone: DST gap slots absent and non-existent local times rejected", async () => {
      const Z = await business("pz", { work_start: 0, work_end: 1440, first_min: 60 });
      const settings = await ok("GET", "/api/settings", undefined, Z.owner, 200);
      await ok("PATCH", "/api/settings", { name: settings.name, timezone: "America/New_York", buffer_min: 30, step_min: 30, version: settings.version }, Z.owner, 200);
      const gap = "2027-03-14";
      const s = await starts(Z, gap);
      assert.ok(s.includes("01:30") && !s.includes("02:00") && !s.includes("02:30") && s.includes("03:00"), s.slice(0, 8).join(","));
      const r = await book(Z, gap, 150);
      assert.ok(["NONEXISTENT_LOCAL_TIME", "CUSTOMER_SLOT_STALE"].includes(r.data.error), r.data.error);
      const j = await book(Z, gap, 60);
      assert.equal(j.status, 201);
      const local = (await admin.query("SELECT to_char(start_at AT TIME ZONE 'America/New_York','YYYY-MM-DD HH24:MI') l FROM jobs WHERE id=$1", [j.data.id])).rows[0].l;
      assert.equal(local, "2027-03-14 01:00");
      assert.ok(!(await starts(Z, gap)).includes(hm(90)), "01:30 + 60 min + 30 buffer collides across the DST jump");
    });

    await t.test("authentication throttling remains enforced (30 attempts per IP and path per 15 minutes)", async () => {
      await resetThrottle();
      const statuses = [];
      for (let i = 0; i < 31; i++) statuses.push((await req("POST", "/api/login", { email: "nobody@example.test", slug: "no-such-tenant", password: "Wrong-password-123" }, {})).status);
      assert.ok(statuses.slice(0, 30).every((x) => x === 401), statuses.join(","));
      assert.equal(statuses[30], 429);
      await resetThrottle();
    });

    await t.test("availability is throttled per actor (60/min) without affecting other actors", async () => {
      const L = await business("pl", { first_min: 60 });
      const statuses = [];
      for (let i = 0; i < 61; i++) statuses.push((await req("POST", "/api/availability", { date: D, items: L.items }, L.customer)).status);
      assert.ok(statuses.slice(0, 60).every((x) => x === 201), statuses.join(","));
      const limited = await req("POST", "/api/availability", { date: D, items: L.items }, L.customer);
      assert.deepEqual([limited.status, limited.data.error], [429, "AVAILABILITY_RATE_LIMITED"]);
      assert.equal((await req("POST", "/api/availability", { date: D, items: L.items }, L.owner)).status, 201, "other actor unaffected");
      await admin.query("DELETE FROM auth_limits");
    });

    await t.test("tenant isolation of policies and persistence across restart", async () => {
      const own = await ok("GET", "/api/scheduling-policy", undefined, B.owner, 200);
      assert.equal(own.version, 0);
      assert.deepEqual(own.policy.layers, {});
      const leak = await h.tenantTx(B.owner, async (c) => (await c.query("SELECT count(*)::int n FROM scheduling_policies WHERE tenant_id=$1", [A.owner.tenant_id])).rows[0].n);
      assert.equal(leak, 0);
      const before = await ok("GET", "/api/scheduling-policy", undefined, A.owner, 200);
      await h.close();
      h = await harness();
      // The client may reuse a pooled socket that the stopped server closed; retry once on a fresh connection.
      await req("GET", "/api/session", undefined, A.owner).catch(() => null);
      const after = await ok("GET", "/api/scheduling-policy", undefined, A.owner, 200);
      assert.deepEqual({ v: after.version, p: after.policy }, { v: before.version, p: before.policy });
      assert.equal((await starts(A, N)).at(-1), "15:00");
    });
  } finally {
    await h.close();
    await admin.end();
  }
});
