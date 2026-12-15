"use strict";
// M03 Phase F: inventory, purchasing and job consumption. Expected values are worked by hand; concurrency is exercised for real.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("inventory: weighted-average valuation, concurrency, no duplicate deduction, job costs, history", async (t) => {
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
    const owner = await h.register("inv"), other = await h.register("inv2");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await ok("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
    const mkTech = async (suffix) => {
      const u = await h.invite(owner, "technician", suffix);
      await ok("POST", "/api/technicians", { user_id: u.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
      return u;
    };
    const tech = await mkTech("it1"), tech2 = await mkTech("it2");
    const accountant = await h.invite(owner, "accountant", "ia"), dispatcher = await h.invite(owner, "dispatcher", "id");
    const login = await h.invite(owner, "customer", "ic");
    const customer = await ok("POST", "/api/customers", { user_id: login.user_id, name: "ลูกค้า" }, owner);
    const site = await ok("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: customer.id }, owner);
    let offset = 3;
    const newJob = async (technician = tech) => {
      const date = day(offset++), items = [{ service_id: svc.id, quantity: 1 }];
      const quote = await ok("POST", "/api/availability", { date, items }, owner);
      return ok("POST", "/api/jobs", { date, minute: 600, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: quote.quote_fingerprint, technician_id: technician.user_id }, owner);
    };
    const wh = await ok("POST", "/api/inventory/locations", { name: "คลังกลาง", kind: "WAREHOUSE" }, owner);
    const van = await ok("POST", "/api/inventory/locations", { name: "รถช่าง", kind: "VAN", branch_id: branch.id }, owner);
    const item = (sku, name, extra = {}) => ok("POST", "/api/inventory/items", { sku, name, unit: "ชิ้น", ...extra }, accountant);
    const receipt = (i, loc, q, total, s = accountant) => req("POST", "/api/inventory/receipts", { item_id: i.id, location_id: loc.id, qty: q, total_cost_satang: total, reference: "ใบรับสินค้าทดสอบ" }, s);
    const issue = (i, loc, q, job, s = owner, key = randomUUID()) => req("POST", "/api/inventory/issue-to-job", { job_id: job.id, item_id: i.id, location_id: loc.id, qty: q }, s, key);
    const bal = async (i, loc) => (await admin.query("SELECT qty::text,value_satang::text FROM stock_balances WHERE item_id=$1 AND location_id=$2", [i.id, loc.id])).rows[0];
    const costs = async (job) => (await admin.query("SELECT category,kind,amount_satang,source_movement_id IS NOT NULL AS from_stock FROM job_costs WHERE job_id=$1 ORDER BY created_at", [job.id])).rows;

    await t.test("catalog and access: finance roles manage, ops read, technicians read items only, customers nothing", async () => {
      const gasket = await item("GSK-01", "ซีลยาง", { category: "PART", low_stock_threshold: "2.5" });
      assert.deepEqual([gasket.sku, gasket.category, gasket.low_stock_threshold], ["GSK-01", "PART", "2.500"]);
      assert.equal((await req("POST", "/api/inventory/items", { sku: "GSK-01", name: "ซ้ำ", unit: "ชิ้น" }, accountant)).status, 409, "SKU is unique per tenant");
      assert.equal((await req("POST", "/api/inventory/items", { sku: "bad sku!", name: "x", unit: "ชิ้น" }, accountant)).status, 400);
      assert.equal((await req("POST", "/api/inventory/items", { sku: "X1", name: "x", unit: "ชิ้น" }, dispatcher)).status, 403);
      assert.equal((await req("POST", "/api/inventory/locations", { name: "x" }, accountant)).status, 403, "only owner/admin create locations");
      assert.equal((await ok("GET", "/api/inventory/items", undefined, tech, 200)).length, 1);
      assert.equal((await h.request("GET", "/api/inventory/balances", undefined, tech)).status, 403, "technicians do not browse stock levels");
      assert.equal((await h.request("GET", "/api/inventory/items", undefined, login)).status, 403);
      assert.deepEqual((await h.tenantTx(other, (c) => c.query("SELECT (SELECT count(*) FROM inventory_items)::int a,(SELECT count(*) FROM stock_movements)::int b"))).rows[0], { a: 0, b: 0 });
      const stale = await req("PATCH", `/api/inventory/items/${gasket.id}`, { expected_version: 9, name: "x" }, accountant);
      assert.equal(stale.data.error, "VERSION_CONFLICT");
      t.gasket = gasket;
    });

    await t.test("purchases: totals in exact satang, partial receipts, over-receipt refused, retries replayed, cancellation rules", async () => {
      const A = await item("PUR-A", "สายไฟ"), B = await item("PUR-B", "น้ำยา");
      const sup = await ok("POST", "/api/suppliers", { name: "ซัพพลายเออร์ภายใน", contact: "02-000-0000" }, accountant);
      assert.equal((await req("POST", "/api/purchases", { supplier_id: sup.id, location_id: wh.id, lines: [] }, accountant)).status, 400);
      assert.equal((await req("POST", "/api/purchases", { supplier_id: sup.id, location_id: wh.id, lines: [{ item_id: A.id, qty: "1.2345", unit_cost_satang: 1 }] }, accountant)).data.error, "INVALID_QUANTITY");
      const po = await ok("POST", "/api/purchases", { supplier_id: sup.id, location_id: wh.id, lines: [{ item_id: A.id, qty: "10", unit_cost_satang: 100 }, { item_id: B.id, qty: "3.5", unit_cost_satang: 1999 }] }, accountant);
      // 10 x 100 = 1000; 3.5 x 1999 = 6996.5 -> 6997 (half up); total 7997
      assert.deepEqual([po.number, po.total_satang, po.status], [`PO${new Date().getUTCFullYear()}-000001`, 7997, "ORDERED"]);
      assert.equal((await ok("GET", `/api/purchases/${po.id}`, undefined, dispatcher, 200)).lines[0].unit_cost_satang, undefined, "dispatchers do not see prices");
      const key = randomUUID();
      const r1 = await req("POST", `/api/purchases/${po.id}/receive`, { lines: [{ line_no: 1, qty: "4" }] }, accountant, key);
      assert.equal(r1.status, 201, JSON.stringify(r1.data));
      assert.equal((await req("POST", `/api/purchases/${po.id}/receive`, { lines: [{ line_no: 1, qty: "4" }] }, accountant, key)).data.movements[0].movement_id, r1.data.movements[0].movement_id, "a retried request replays");
      assert.deepEqual(await bal(A, wh), { qty: "4.000", value_satang: "400" });
      assert.equal(r1.data.status, "PARTIALLY_RECEIVED");
      assert.equal((await req("POST", `/api/purchases/${po.id}/receive`, { lines: [{ line_no: 1, qty: "6.001" }] }, accountant)).data.error, "OVER_RECEIPT");
      assert.equal((await req("POST", `/api/purchases/${po.id}/cancel`, { reason: "x" }, accountant)).data.error, "PURCHASE_CLOSED", "a purchase with receipts cannot be cancelled");
      const r2 = await ok("POST", `/api/purchases/${po.id}/receive`, { lines: [{ line_no: 1, qty: "6" }, { line_no: 2, qty: "3.5" }] }, accountant);
      assert.equal(r2.status, "RECEIVED");
      assert.deepEqual([await bal(A, wh), await bal(B, wh)], [{ qty: "10.000", value_satang: "1000" }, { qty: "3.500", value_satang: "6997" }]);
      assert.equal((await req("POST", `/api/purchases/${po.id}/receive`, { lines: [{ line_no: 1, qty: "1" }] }, accountant)).data.error, "PURCHASE_CLOSED");
      const po2 = await ok("POST", "/api/purchases", { supplier_id: sup.id, location_id: wh.id, lines: [{ item_id: A.id, qty: "1", unit_cost_satang: 1 }] }, accountant);
      assert.equal((await ok("POST", `/api/purchases/${po2.id}/cancel`, { reason: "สั่งผิด" }, accountant)).status, "CANCELLED");
      assert.equal((await req("POST", `/api/purchases/${po.id}/receive`, { lines: [{ line_no: 1, qty: "1" }] }, dispatcher)).status, 403);
    });

    await t.test("weighted-average valuation matches hand-computed fixtures and never drifts", async () => {
      const X = await item("AVG-X", "น้ำยาล้าง"), Y = await item("AVG-Y", "ผ้า");
      const job = await newJob();
      await receipt(X, wh, "10", 1000);
      const out = async (i, loc, q) => (await issue(i, loc, q, job)).data;
      assert.equal((await out(X, wh, "4")).value_delta_satang, -400, "10 units worth 1000 -> 4 units cost 400");
      await receipt(X, wh, "6", 900); // 12 units, value 1500, average 125
      assert.deepEqual(await bal(X, wh), { qty: "12.000", value_satang: "1500" });
      assert.equal((await out(X, wh, "5")).value_delta_satang, -625, "1500 * 5 / 12 = 625");
      assert.deepEqual(await bal(X, wh), { qty: "7.000", value_satang: "875" });
      assert.equal((await out(X, wh, "7")).value_delta_satang, -875, "emptying the stock takes the whole remaining value");
      assert.deepEqual(await bal(X, wh), { qty: "0.000", value_satang: "0" });
      await receipt(Y, wh, "3", 100);
      const cuts = [(await out(Y, wh, "1")).value_delta_satang, (await out(Y, wh, "1")).value_delta_satang, (await out(Y, wh, "1")).value_delta_satang];
      assert.deepEqual(cuts, [-33, -34, -33], "100/3 rounds half up per issue; the parts add up to exactly 100");
      assert.equal((await issue(Y, wh, "0.001", job)).data.error, "INSUFFICIENT_STOCK", "nothing left to issue");
      t.job = job;
    });

    await t.test("concurrent issues never oversell, retries never deduct twice, and history reconciles", async () => {
      const C = await item("CON-C", "น็อต", { category: "PART" });
      const job = await newJob();
      await receipt(C, wh, "5", 500);
      const results = await Promise.all(Array.from({ length: 10 }, () => issue(C, wh, "1", job)));
      assert.deepEqual(results.map((r) => r.status).sort(), [201, 201, 201, 201, 201, 409, 409, 409, 409, 409]);
      assert.ok(results.filter((r) => r.status === 409).every((r) => r.data.error === "INSUFFICIENT_STOCK"));
      assert.deepEqual(await bal(C, wh), { qty: "0.000", value_satang: "0" });
      assert.deepEqual((await costs(job)).map((c) => [c.category, c.amount_satang]), Array(5).fill(["PART", 100]), "each issue posted one job cost, valued at the average");
      await receipt(C, wh, "3", 300);
      const key = randomUUID();
      const dup = await Promise.all(Array.from({ length: 5 }, () => issue(C, wh, "1", job, owner, key)));
      assert.ok(dup.every((r) => r.status === 201), JSON.stringify(dup.map((r) => r.status)));
      assert.equal(new Set(dup.map((r) => r.data.id)).size, 1, "five identical retries are one movement");
      assert.deepEqual(await bal(C, wh), { qty: "2.000", value_satang: "200" });
      assert.equal((await costs(job)).length, 6, "and one job cost");
      assert.equal((await issue(C, wh, "2", job, owner, key)).data.error, "IDEMPOTENCY_CONFLICT", "the same key with another quantity is refused");
      const rec = await ok("GET", "/api/inventory/reconcile", undefined, accountant, 200);
      assert.deepEqual([rec.consistent, rec.differences.length], [true, 0]);
    });

    await t.test("job consumption feeds job profit; returns reverse exactly; historical costs never change", async () => {
      const D = await item("JOB-D", "ท่อทองแดง", { category: "PART" });
      const job = await newJob();
      await receipt(D, wh, "3", 1000); // avg 333.33
      const m = (await issue(D, wh, "2", job)).data; // 1000*2/3 = 666.67 -> 667
      assert.equal(m.value_delta_satang, -667);
      let p = await ok("GET", `/api/finance/jobs/${job.id}/profit`, undefined, accountant, 200);
      assert.equal(p.direct_costs.by_category.PART, 667, "inventory cost reaches the job profit");
      await receipt(D, wh, "10", 100000); // a later, much dearer purchase must not touch history
      assert.equal((await costs(job))[0].amount_satang, 667, "historical cost unchanged by later receipts");
      const ret = (q, key) => req("POST", "/api/inventory/returns", { movement_id: m.id, qty: q }, owner, key);
      const r1 = await ret("1");
      assert.equal(r1.status, 201, JSON.stringify(r1.data));
      assert.equal(r1.data.value_delta_satang, 334, "half of 667 rounded half up");
      assert.equal((await ret("1.001")).data.error, "OVER_RETURN");
      assert.equal((await ret("1")).data.value_delta_satang, 333, "the last return takes exactly the remainder: 334 + 333 = 667");
      assert.equal((await ret("0.001")).data.error, "OVER_RETURN");
      assert.deepEqual((await costs(job)).map((c) => [c.kind, c.amount_satang]), [["COST", 667], ["REVERSAL", 334], ["REVERSAL", 333]]);
      p = await ok("GET", `/api/finance/jobs/${job.id}/profit`, undefined, accountant, 200);
      assert.equal(p.direct_costs.by_category.PART, 0, "fully returned stock leaves no cost on the job");
      assert.equal((await admin.query("SELECT count(*)::int n FROM job_costs WHERE job_id=$1 AND source_movement_id=$2", [job.id, m.id])).rows[0].n, 1);
      await assert.rejects(h.tenantTx(accountant, (c) => c.query("INSERT INTO job_costs(tenant_id,job_id,category,description,amount_satang,incurred_on,recorded_by,source_movement_id) VALUES(public.authenticated_tenant(),$1,'PART','forged',1,current_date,$2,$3)", [job.id, accountant.user_id, m.id])), /COST_SOURCE_FORBIDDEN|42501|23505/, "stock-sourced costs cannot be forged");
      const cancelled = await newJob();
      await ok("POST", `/api/jobs/${cancelled.id}/transition`, { action: "cancel", reason: "ทดสอบ" }, owner);
      assert.equal((await issue(D, wh, "1", cancelled)).data.error, "JOB_NOT_ACTIVE", "no consumption on a cancelled job");
    });

    await t.test("technicians may issue only to their own job; every other stock operation is closed to them", async () => {
      const E = await item("TEC-E", "สายยาง");
      await receipt(E, van, "5", 250);
      const mine = await newJob(tech), theirs = await newJob(tech2);
      assert.equal((await issue(E, van, "1", mine, tech)).status, 201);
      assert.equal((await issue(E, van, "1", theirs, tech)).status, 404, "another technician's job is not visible to them");
      assert.equal((await ok("GET", `/api/inventory/movements?job_id=${mine.id}`, undefined, tech, 200)).length, 1);
      assert.equal((await ok("GET", `/api/inventory/movements?job_id=${mine.id}`, undefined, tech, 200))[0].value_delta_satang, undefined, "costs are hidden from technicians");
      for (const [path, body] of [["/api/inventory/receipts", { item_id: E.id, location_id: van.id, qty: "1", total_cost_satang: 1 }], ["/api/inventory/transfers", { item_id: E.id, from_location_id: van.id, to_location_id: wh.id, qty: "1" }], ["/api/inventory/adjustments", { item_id: E.id, location_id: van.id, qty: "-1", reason: "x" }]])
        assert.equal((await req("POST", path, body, tech)).status, 403, path);
      await assert.rejects(h.tenantTx(tech, (c) => c.query("SELECT * FROM stock_apply($1,$2,$3,'ISSUE',1,NULL,$4,NULL,NULL,NULL,NULL,NULL,NULL,NULL,$5)", [owner.tenant_id, E.id, van.id, theirs.id, tech.user_id])), /STOCK_FORBIDDEN/, "the database enforces it too");
    });

    await t.test("transfers conserve quantity and value, even in opposite directions at once; adjustments are owner/admin and explained", async () => {
      const F = await item("TRF-F", "ปะเก็น");
      await receipt(F, wh, "6", 1200);
      const xfer = (from, to, q, key = randomUUID()) => req("POST", "/api/inventory/transfers", { item_id: F.id, from_location_id: from.id, to_location_id: to.id, qty: q }, dispatcher, key);
      const first = await xfer(wh, van, "2");
      assert.equal(first.status, 201, JSON.stringify(first.data));
      assert.deepEqual([await bal(F, wh), await bal(F, van)], [{ qty: "4.000", value_satang: "800" }, { qty: "2.000", value_satang: "400" }]);
      assert.equal((await xfer(wh, van, "9")).data.error, "INSUFFICIENT_STOCK");
      assert.equal((await xfer(wh, wh, "1")).data.error, "INVALID_TRANSFER");
      const rounds = await Promise.all([...Array(6)].map((_, i) => (i % 2 ? xfer(wh, van, "1") : xfer(van, wh, "1"))));
      assert.ok(rounds.every((r) => r.status === 201 || r.data.error === "INSUFFICIENT_STOCK"), JSON.stringify(rounds.map((r) => r.data.error ?? r.status)) + " (no deadlock retries allowed)");
      const total = (await admin.query("SELECT sum(qty)::text q,sum(value_satang)::text v FROM stock_balances WHERE item_id=$1", [F.id])).rows[0];
      assert.deepEqual(total, { q: "6.000", v: "1200" }, "nothing is created or lost by moving stock");
      assert.deepEqual((await ok("GET", "/api/inventory/reconcile", undefined, accountant, 200)).consistent, true);
      const adj = (b, s = owner) => req("POST", "/api/inventory/adjustments", { item_id: F.id, location_id: wh.id, ...b }, s);
      assert.equal((await adj({ qty: "-1", reason: "ชำรุด" }, accountant)).status, 403);
      assert.equal((await adj({ qty: "-1" })).status, 400, "a reason is mandatory");
      const before = await bal(F, wh);
      const loss = await adj({ qty: "-1", reason: "ชำรุด" });
      assert.equal(loss.status, 201);
      const avg = Number(before.value_satang) / Number(before.qty);
      assert.equal(Number(loss.data.value_delta_satang), -Math.round(avg), "a loss is valued at the average cost");
      assert.equal((await adj({ qty: "2", total_cost_satang: 500, reason: "พบของเพิ่ม" })).status, 201);
      assert.equal((await adj({ qty: "-999", reason: "x" })).data.error, "INSUFFICIENT_STOCK");
    });

    await t.test("only stock_apply can write stock; history is append-only; valuation, low stock and visibility", async () => {
      for (const sql of ["UPDATE stock_balances SET qty=999", "INSERT INTO stock_balances(tenant_id,item_id,location_id,qty,value_satang) SELECT tenant_id,item_id,location_id,1,1 FROM stock_balances LIMIT 1", "DELETE FROM stock_balances"])
        await assert.rejects(h.tenantTx(owner, (c) => c.query(sql)), /STOCK_WRITE_FORBIDDEN|permission denied/, sql);
      for (const sql of ["UPDATE stock_movements SET qty_delta=1", "DELETE FROM stock_movements"])
        await assert.rejects(h.tenantTx(owner, (c) => c.query(sql)), /STOCK_HISTORY_IMMUTABLE|permission denied/, sql);
      await assert.rejects(admin.query("UPDATE stock_movements SET reason='x'"), /STOCK_HISTORY_IMMUTABLE/, "even the owner role cannot rewrite history");
      await assert.rejects(admin.query("UPDATE stock_balances SET qty=qty+1"), /STOCK_WRITE_FORBIDDEN/, "nor edit balances outside the function");
      const val = await ok("GET", "/api/inventory/valuation", undefined, accountant, 200);
      const sum = (await admin.query("SELECT COALESCE(sum(value_satang),0)::text v FROM stock_balances WHERE tenant_id=$1", [owner.tenant_id])).rows[0].v;
      assert.deepEqual([val.method, String(val.total_value_satang)], ["WEIGHTED_AVERAGE", sum], "the valuation equals the ledger");
      assert.equal((await h.request("GET", "/api/inventory/valuation", undefined, dispatcher)).status, 403);
      const dispatcherView = await ok("GET", "/api/inventory/balances", undefined, dispatcher, 200);
      assert.ok(dispatcherView.length > 0 && dispatcherView.every((r) => r.value_satang === undefined), "dispatchers see quantities, not values");
      assert.ok((await ok("GET", "/api/inventory/balances", undefined, accountant, 200)).every((r) => r.value_satang !== undefined));
      const low = await ok("GET", "/api/inventory/low-stock", undefined, dispatcher, 200);
      assert.deepEqual(low.map((i) => i.sku), ["GSK-01"], "the PART with a threshold and no stock is flagged");
      await receipt(t.gasket, wh, "3", 300);
      assert.deepEqual(await ok("GET", "/api/inventory/low-stock", undefined, dispatcher, 200), []);
      const moves = await ok("GET", "/api/inventory/movements?limit=5", undefined, owner, 200);
      assert.ok(moves.length > 5 && moves[0].seq > moves[1].seq, "movements are listed newest first");
      assert.deepEqual((await ok("GET", "/api/inventory/reconcile", undefined, owner, 200)).consistent, true);
    });

    await t.test("branch authorization precedes inventory posting and replay, including reversals", async () => {
      const scoped = await h.invite(owner, "admin", "invscope");
      const limit = (id) => ok("PUT", `/api/members/${scoped.user_id}/branches`, { branch_ids: [id] }, owner, 200);
      const elsewhere = await ok("POST", "/api/branches", { name: "B2", address: "Synthetic" }, owner);
      const job = await newJob(), part = await item("SCOPE", "สายไฟ");
      await receipt(part, wh, "5", 500);
      await limit(branch.id);
      const key = randomUUID(), undo = randomUUID();
      const issued = await issue(part, wh, "3", job, scoped, key);
      assert.equal(issued.status, 201);
      const back = (id) => req("POST", "/api/inventory/returns", { movement_id: issued.data.id, qty: "1" }, scoped, id);
      assert.equal((await back(undo)).status, 201);
      await limit(elsewhere.id);
      for (const k of [key, randomUUID()]) assert.equal((await issue(part, wh, "3", job, scoped, k)).status, 404);
      for (const k of [undo, randomUUID()]) assert.equal((await back(k)).status, 404);
      assert.deepEqual(await ok("GET", `/api/inventory/movements?job_id=${job.id}`, undefined, scoped, 200), []);
      assert.equal((await req("GET", "/api/inventory/reconcile", undefined, scoped)).status, 403);
      assert.equal((await ok("GET", "/api/inventory/valuation", undefined, scoped, 200)).can_reconcile, false);
      assert.equal((await ok("GET", "/api/inventory/valuation", undefined, owner, 200)).can_reconcile, true);
      assert.deepEqual((await costs(job)).map(c => [c.kind, c.amount_satang]), [["COST", 300], ["REVERSAL", 100]]);
      assert.equal((await bal(part, wh)).value_satang, "300");
      assert.equal((await ok("GET", "/api/inventory/reconcile", undefined, owner, 200)).consistent, true);
    });

    await t.test("the inventory entitlement gates every inventory route on the backend", async () => {
      const plan = (await admin.query("INSERT INTO plans(code,name,features,limits) VALUES('no-inv','No','{\"finance\":true}','{}') RETURNING id")).rows[0].id;
      await admin.query("INSERT INTO subscriptions(tenant_id,plan_id,status,period_start,period_end,activation_basis,activation_reason,activated_by,activated_at) VALUES($1,$2,'ACTIVE',now()-interval '1 day',now()+interval '30 days','GRANT','synthetic test fixture grant',$1,now())", [owner.tenant_id, plan]);
      for (const [m, p] of [["GET", "/api/inventory/items"], ["GET", "/api/purchases"], ["GET", "/api/suppliers"], ["POST", "/api/inventory/receipts"]]) assert.equal((await h.request(m, p, m === "POST" ? {} : undefined, accountant, { "Idempotency-Key": randomUUID() })).data.error, "PLAN_FEATURE_REQUIRED", p);
      await admin.query("DELETE FROM subscriptions WHERE tenant_id=$1", [owner.tenant_id]);
      await admin.query("DELETE FROM plans WHERE id=$1", [plan]);
    });
  } finally {
    await h.close();
    await admin.end();
  }
});
