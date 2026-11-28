"use strict";
// M03 Phase G: analytics are computed from real records. Every expected figure below is worked by hand from the fixture.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("analytics: consistent definitions, branch and role scoping, no invented numbers", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s, key = randomUUID()) => h.request(m, p, b, s, { "Idempotency-Key": key });
  const ok = async (m, p, b, s, status = 201) => {
    const r = await req(m, p, b, s);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  try {
    await admin.query("DELETE FROM auth_limits");
    const owner = await h.register("an"), other = await h.register("an2");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await ok("POST", "/api/services", { name: "ล้างแอร์", price_satang: 100000, first_min: 60, additional_min: 30 }, owner);
    const b1 = await ok("POST", "/api/branches", { name: "สาขา 1", address: "Synthetic" }, owner), b2 = await ok("POST", "/api/branches", { name: "สาขา 2", address: "Synthetic" }, owner);
    const mkTech = async (suffix, branch) => {
      const u = await h.invite(owner, "technician", suffix);
      await ok("POST", "/api/technicians", { user_id: u.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
      return u;
    };
    const tech1 = await mkTech("an1", b1), tech2 = await mkTech("an2", b2);
    const accountant = await h.invite(owner, "accountant", "aa"), dispatcher = await h.invite(owner, "dispatcher", "ad");
    const mkCustomer = async (suffix, name) => {
      const login = await h.invite(owner, "customer", suffix);
      const c = await ok("POST", "/api/customers", { user_id: login.user_id, name }, owner);
      return { c, site: await ok("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: c.id }, owner), login };
    };
    const A = await mkCustomer("ca", "ลูกค้า A"), B = await mkCustomer("cb", "ลูกค้า B");
    let offset = 3;
    const job = async (who, tech, state) => {
      const date = day(offset++), items = [{ service_id: svc.id, quantity: 1 }];
      const quote = await ok("POST", "/api/availability", { date, items }, owner);
      const j = await ok("POST", "/api/jobs", { date, minute: 600, site_id: who.site.id, customer_id: who.c.id, items, quote_fingerprint: quote.quote_fingerprint, technician_id: tech.user_id }, owner);
      if (state === "CANCELLED") await ok("POST", `/api/jobs/${j.id}/transition`, { action: "cancel", reason: "ทดสอบ" }, owner);
      else if (state === "ACCEPTED") await admin.query("UPDATE jobs SET state='ACCEPTED' WHERE id=$1", [j.id]);
      return j;
    };
    const invoice = async (j) => ok("POST", "/api/invoices", { job_id: j.id }, accountant);
    const cost = (j, category, amount) => ok("POST", "/api/job-costs", { job_id: j.id, category, description: "ทดสอบ", amount_satang: amount, incurred_on: day(0) }, accountant);
    const pay = (inv, amount) => ok("POST", "/api/payments", { invoice_id: inv.id, amount_satang: amount, method: "CASH" }, accountant);

    // Fixture. J1,J2: branch 1, customer A. J3: branch 2, customer A. J4: branch 2 cancelled, customer B. J5: branch 2 confirmed, customer B.
    const J1 = await job(A, tech1, "ACCEPTED"), J2 = await job(A, tech1, "ACCEPTED"), J3 = await job(A, tech2, "ACCEPTED"), J4 = await job(B, tech2, "CANCELLED"), J5 = await job(B, tech2, "CONFIRMED");
    assert.deepEqual((await admin.query("SELECT branch_id FROM jobs WHERE id=ANY($1) ORDER BY start_at", [[J1.id, J2.id, J3.id]])).rows.map((r) => r.branch_id), [b1.id, b1.id, b2.id], "jobs inherit the technician's branch");
    const i1 = await invoice(J1), i2 = await invoice(J2), i3 = await invoice(J3);
    await ok("POST", "/api/credit-notes", { invoice_id: i1.id, lines: [{ description: "ส่วนลดย้อนหลัง", qty: 1, unit_satang: 10000 }], reason: "ทดสอบ" }, accountant);
    await pay(i1, 60000); await pay(i3, 100000);
    await cost(J1, "MATERIAL", 15000); await cost(J1, "PART", 5000); await cost(J3, "TRAVEL", 2000);
    const item = await ok("POST", "/api/inventory/items", { sku: "AN-1", name: "น้ำยา", unit: "ขวด" }, accountant);
    const loc = await ok("POST", "/api/inventory/locations", { name: "คลัง", kind: "WAREHOUSE" }, owner);
    await ok("POST", "/api/inventory/receipts", { item_id: item.id, location_id: loc.id, qty: "10", total_cost_satang: 1000 }, accountant);
    await ok("POST", "/api/inventory/issue-to-job", { job_id: J3.id, item_id: item.id, location_id: loc.id, qty: "2" }, owner); // 2 x 100 = 200 PART on J3
    const range = `from=${day(0)}&to=${day(30)}`;
    const get = (q, s = owner, status = 200) => ok("GET", `/api/analytics?${q}`, undefined, s, status);

    await t.test("whole business: every figure matches the hand-computed fixture", async () => {
      const a = await get(range);
      assert.deepEqual([a.jobs.scheduled_in_period, a.jobs.completed, a.jobs.cancelled, a.jobs.by_state.CONFIRMED, a.jobs.completion_rate_bp, a.jobs.cancellation_rate_bp], [5, 3, 1, 1, 7500, 2000]);
      assert.deepEqual([a.bookings.created, a.bookings.kept, a.bookings.conversion_bp], [5, 4, 8000]);
      assert.deepEqual(a.bookings.by_source, [{ source: "OWN", n: 5 }]);
      assert.deepEqual(a.technicians.map((x) => [x.name, x.jobs, x.completed, x.booked_minutes]).sort(), [...a.technicians.map((x) => [x.name, x.jobs, x.completed, x.booked_minutes])].sort());
      assert.deepEqual(a.technicians.map((x) => [x.jobs, x.completed, x.booked_minutes]).sort(), [[2, 1, 120], [2, 2, 120]].sort(), "tech1: J1,J2 done; tech2: J3 done, J5 pending, J4 cancelled excluded");
      assert.deepEqual(a.services, [{ service: "ล้างแอร์", jobs: 4, units: 4 }], "cancelled jobs do not count as demand");
      assert.deepEqual([a.repeat.customers, a.repeat.repeat_customers, a.repeat.repeat_rate_bp], [2, 1, 5000], "A has three jobs, B only one live job");
      assert.deepEqual([a.warranty.issued, a.reminders.overdue, a.reminders.next_30_days], [0, 0, 0]);
      const m = a.money;
      assert.deepEqual([m.revenue.invoiced_jobs, m.revenue.invoiced_total_satang, m.revenue.vat_satang, m.revenue.net_revenue_satang], [3, 290000, 0, 290000], "100000-10000 credit + 100000 + 100000");
      assert.deepEqual([m.profit.direct_costs_satang, m.profit.gross_profit_satang, m.profit.margin_bp], [22200, 267800, 9234], "costs 15000+5000+2000+200; 267800/290000 = 92.34%");
      assert.equal(m.cash.net_received_satang, 160000, "60000 + 100000 received");
      assert.deepEqual([m.receivables.total_satang, m.receivables.invoices, m.receivables.buckets.not_due_satang], [130000, 2, 130000], "J1 100000-10000-60000=30000, J2 100000");
      assert.deepEqual([m.expenses.by_category, m.expenses.total_satang, m.expenses.from_inventory_satang], [{ MATERIAL: 15200, PART: 5000, TRAVEL: 2000 }, 22200, 200]);
      assert.deepEqual([a.inventory.items, a.inventory.total_value_satang], [[{ sku: "AN-1", name: "น้ำยา", unit: "ขวด", qty: "2", value_satang: 200 }], 200]);
      const byBranch = Object.fromEntries(a.branches.map((b) => [b.name, b]));
      assert.deepEqual([byBranch["สาขา 1"].jobs, byBranch["สาขา 1"].completed, byBranch["สาขา 1"].revenue_satang, byBranch["สาขา 1"].gross_profit_satang], [2, 2, 190000, 170000]);
      assert.deepEqual([byBranch["สาขา 2"].jobs, byBranch["สาขา 2"].completed, byBranch["สาขา 2"].cancelled, byBranch["สาขา 2"].revenue_satang, byBranch["สาขา 2"].gross_profit_satang], [2, 1, 1, 100000, 97800]);
      for (const k of ["revenue", "profit", "cash", "receivables", "expenses"]) assert.ok(typeof m[k].basis === "string" && m[k].basis.length > 10, `${k} states its definition`);
      const s = await ok("GET", `/api/finance/summary?${range}`, undefined, accountant, 200);
      assert.deepEqual([s.totals.net_revenue_satang, s.totals.gross_profit_satang, s.totals.cash_received_net_satang, s.totals.receivable_satang], [m.revenue.net_revenue_satang, m.profit.gross_profit_satang, m.cash.net_received_satang, 130000], "analytics and the finance summary agree");
    });

    await t.test("branch filter narrows every section to that branch", async () => {
      const one = await get(`${range}&branch_id=${b1.id}`);
      assert.deepEqual([one.jobs.scheduled_in_period, one.jobs.completed, one.jobs.completion_rate_bp, one.bookings.created, one.repeat.customers, one.repeat.repeat_rate_bp], [2, 2, 10000, 2, 1, 10000]);
      assert.deepEqual([one.money.revenue.net_revenue_satang, one.money.profit.gross_profit_satang, one.money.cash.net_received_satang, one.money.receivables.total_satang, one.money.expenses.total_satang, one.money.expenses.from_inventory_satang], [190000, 170000, 60000, 130000, 20000, 0]);
      assert.deepEqual(one.inventory.items, []);
      assert.deepEqual(one.branches.map((b) => b.name), ["สาขา 1"]);
      const two = await get(`${range}&branch_id=${b2.id}`);
      assert.deepEqual([two.jobs.scheduled_in_period, two.jobs.completion_rate_bp, two.money.revenue.net_revenue_satang, two.money.profit.gross_profit_satang, two.money.cash.net_received_satang, two.money.receivables.total_satang, two.money.expenses.total_satang, two.money.expenses.from_inventory_satang], [3, 5000, 100000, 97800, 100000, 0, 2200, 200]);
      const sum = (f) => f(one) + f(two);
      assert.equal(sum((x) => x.money.revenue.net_revenue_satang), 290000, "branches add up to the whole");
      assert.equal(sum((x) => x.money.cash.net_received_satang), 160000);
      assert.equal(sum((x) => x.money.expenses.total_satang), 22200);
      assert.equal((await ok("GET", `/api/analytics?${range}&branch_id=${randomUUID()}`, undefined, owner, 404)).error, "NOT_FOUND");
    });

    await t.test("an empty period reports zeros and no invented rates; periods are validated", async () => {
      const e = await get(`from=${day(-200)}&to=${day(-190)}`);
      assert.deepEqual([e.jobs.scheduled_in_period, e.jobs.completion_rate_bp, e.bookings.conversion_bp, e.repeat.repeat_rate_bp, e.money.revenue.net_revenue_satang, e.money.profit.margin_bp, e.money.cash.net_received_satang, e.money.expenses.total_satang], [0, null, null, null, 0, null, 0, 0]);
      assert.equal(e.money.receivables.total_satang, 130000, "receivables are as of now, whatever the period");
      assert.equal((await ok("GET", `/api/analytics?from=${day(5)}&to=${day(1)}`, undefined, owner, 400)).error, "INVALID_PERIOD");
      assert.equal((await ok("GET", `/api/analytics?from=${day(-400)}&to=${day(1)}`, undefined, owner, 400)).error, "INVALID_PERIOD");
      assert.equal((await ok("GET", "/api/analytics?from=banana", undefined, owner, 400)).error, "INVALID_DATE");
      assert.equal((await get("")).to, new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" }), "the default period ends today in the business time zone");
    });

    await t.test("roles: finance roles see money, dispatchers operations only, others nothing; branch-limited staff stay in their branches", async () => {
      assert.ok((await get(range, accountant)).money);
      const d = await get(range, dispatcher);
      assert.equal(d.money, undefined, "no money for dispatchers");
      assert.equal(d.inventory.items.length, 1);
      assert.equal(d.inventory.items[0].value_satang, undefined, "nor inventory values");
      assert.equal(JSON.stringify(d).includes("satang"), false, "no money field leaks to a dispatcher");
      for (const s of [tech1, A.login]) assert.equal((await ok("GET", `/api/analytics?${range}`, undefined, s, 403)).error, "ROLE_FORBIDDEN");
      await admin.query("INSERT INTO membership_branches(tenant_id,user_id,branch_id) VALUES($1,$2,$3)", [owner.tenant_id, dispatcher.user_id, b1.id]);
      const scoped = await get(range, dispatcher);
      assert.deepEqual([scoped.jobs.scheduled_in_period, scoped.branches.map((b) => b.name)], [2, ["สาขา 1"]], "scoped without asking");
      assert.equal((await ok("GET", `/api/analytics?${range}&branch_id=${b2.id}`, undefined, dispatcher, 403)).error, "BRANCH_SCOPE_FORBIDDEN");
    });

    await t.test("tenants never see each other's numbers; the analytics entitlement is enforced on the backend", async () => {
      const o = await get(range, other);
      assert.deepEqual([o.jobs.scheduled_in_period, o.money.revenue.net_revenue_satang, o.money.receivables.total_satang, o.inventory.items.length, o.branches.length], [0, 0, 0, 0, 0]);
      const plan = (await admin.query("INSERT INTO plans(code,name,features,limits) VALUES('no-analytics','x','{\"finance\":true}','{}') RETURNING id")).rows[0].id;
      await admin.query("INSERT INTO subscriptions(tenant_id,plan_id,status,period_start,period_end,activation_basis,activation_reason,activated_by,activated_at) VALUES($1,$2,'ACTIVE',now()-interval '1 day',now()+interval '30 days','GRANT','synthetic test fixture grant',$1,now())", [owner.tenant_id, plan]);
      assert.equal((await ok("GET", `/api/analytics?${range}`, undefined, owner, 402)).error, "PLAN_FEATURE_REQUIRED");
      await admin.query("DELETE FROM subscriptions WHERE tenant_id=$1", [owner.tenant_id]);
      await admin.query("DELETE FROM plans WHERE id=$1", [plan]);
      assert.ok(await get(range), "available again without the plan restriction");
    });
  } finally {
    await h.close();
    await admin.end();
  }
});
