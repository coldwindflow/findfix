"use strict";
// FINDFIX-M08 Workstream A: permanent regressions for SEC-FINAL-001 P2-1 (CRM import), P3-1 (accountant payees) and P3-2 (foreign ids -> 404).
// Ported from the reviewer's probe-a (A3-A5, B1) with the SECURE expectation asserted.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

test("M08-A: CRM import validation, server-side de-duplication, idempotency under concurrency; payees; object-level 404", async () => {
  const h = await harness();
  const owner = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await owner.connect();
  const R = (m, p, b, s, hdr = {}) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...hdr });
  const count = async (tenant, where, args = []) => (await owner.query(`SELECT count(*)::int n FROM customers WHERE tenant_id=$1 AND ${where}`, [tenant, ...args])).rows[0].n;
  try {
    const A = await h.register("m08a"), B = await h.register("m08b");
    const staff = {};
    for (const r of ["dispatcher", "accountant", "technician", "customer"]) staff[r] = await h.invite(A, r, "m08" + r);
    const imp = (rows, s = A) => R("POST", "/api/crm/import", { source_label: "m08", rows }, s);

    // A1: role scope unchanged (owner/admin only).
    for (const r of Object.keys(staff)) assert.equal((await imp([{ name: "x" }], staff[r])).status, 403, r);

    // A3: malformed rows are refused with 400 and nothing is written (before the fix: null row -> 500, junk stored).
    const before = await count(A.tenant_id, "true");
    for (const [rows, code] of [
      [[null], "INVALID_ROW"], [["abc"], "INVALID_ROW"], [[[1]], "INVALID_ROW"],
      [[{ name: "o", email: { a: 1 } }], "INVALID_EMAIL"], [[{ name: "o", phone: { a: 1 } }], "INVALID_PHONE"],
      [[{ name: "junk", email: "not an email" }], "INVALID_EMAIL"], [[{ name: "junk", phone: "abc-xyz" }], "INVALID_PHONE"],
      [[{ phone: "0811111111" }], "INVALID_TEXT"], [[{ name: "ok", phone: "0811111112" }, null], "INVALID_ROW"],
    ]) {
      const r = await imp(rows);
      assert.equal(r.status, 400, JSON.stringify(rows));
      assert.equal(r.data.error, code, JSON.stringify(rows));
    }
    assert.equal((await imp([])).status, 400);
    assert.equal((await imp(Array.from({ length: 501 }, (_, i) => ({ name: "n" + i })))).status, 400);
    assert.equal(await count(A.tenant_id, "true"), before, "a refused file writes nothing (all-or-nothing)");

    // A4: duplicates by phone digits (+66 / separators) or e-mail (case) are skipped, inside the file and against existing customers.
    const d1 = await imp([{ name: "Dup One", phone: "0899000001", email: "dup@example.test" }, { name: "Dup again", phone: "089-900-0001" }, { name: "Dup mail", email: "DUP@example.test" }, { name: "Dup intl", phone: "+66 89 900 0001" }]);
    assert.equal(d1.status, 201);
    assert.deepEqual([d1.data.imported, d1.data.skipped_duplicates, d1.data.platform_marketing_basis], [1, 3, "NONE"]);
    const d2 = await imp([{ name: "Dup third", phone: "0899000001" }, { name: "Fresh", phone: "0899000002" }]);
    assert.deepEqual([d2.data.imported, d2.data.skipped_duplicates], [1, 1]);
    assert.equal(await count(A.tenant_id, "name LIKE 'Dup%'"), 1);
    // Another tenant may hold the same contact (tenant-owned CRM, no cross-tenant de-duplication or disclosure).
    assert.deepEqual((await imp([{ name: "Dup One", phone: "0899000001" }], B)).data.imported, 1);

    // A5: five concurrent requests with one Idempotency-Key -> one import, identical responses.
    const key = randomUUID(), same = { source_label: "m08-idem", rows: [{ name: "Idem", phone: "0877000001" }] };
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => h.request("POST", "/api/crm/import", same, A, { "Idempotency-Key": key })));
    assert.ok(rs.every((r) => [200, 201].includes(r.status)), JSON.stringify(rs.map((r) => r.status)));
    assert.equal(new Set(rs.map((r) => r.data.import_id)).size, 1);
    assert.equal(await count(A.tenant_id, "name='Idem'"), 1);
    // Same key, different body -> conflict.
    assert.equal((await h.request("POST", "/api/crm/import", { ...same, source_label: "other" }, A, { "Idempotency-Key": key })).status, 409);
    // Different keys, same contact, concurrently -> still one customer (advisory lock serializes de-duplication).
    const race = await Promise.all([1, 2, 3, 4].map(() => imp([{ name: "Race", email: "race@example.test" }])));
    assert.ok(race.every((r) => r.status === 201));
    assert.equal(await count(A.tenant_id, "name='Race'"), 1);
    assert.equal(race.reduce((a, r) => a + r.data.imported, 0), 1);

    // B1: accountant can choose a payee and record compensation; payee list exposes only id, name, employment type; other roles 403.
    const branch = (await R("POST", "/api/branches", { name: "B", address: "x" }, A)).data;
    const svc = (await R("POST", "/api/services", { name: "s", price_satang: 1000, first_min: 60, additional_min: 30 }, A)).data;
    const tech = await h.invite(A, "technician", "m08t2");
    assert.equal((await R("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, A)).status, 201);
    const pay = await R("GET", "/api/compensation-records/payees", undefined, staff.accountant);
    assert.equal(pay.status, 200);
    assert.deepEqual(Object.keys(pay.data[0]).sort(), ["employment_type", "id", "name"]);
    assert.ok(pay.data.some((p) => p.id === tech.user_id));
    for (const s of [staff.dispatcher, tech, staff.customer]) assert.equal((await R("GET", "/api/compensation-records/payees", undefined, s)).status, 403);
    assert.equal((await R("GET", "/api/compensation-records/payees", undefined, B)).data.some((p) => p.id === tech.user_id), false, "payees are tenant-scoped");
    const comp = await R("POST", "/api/compensation-records", { technician_id: pay.data.find((p) => p.id === tech.user_id).id, payee_kind: "EMPLOYEE", basis: "PER_JOB", amount_satang: 10000, incurred_on: new Date().toISOString().slice(0, 10) }, staff.accountant);
    assert.equal(comp.status, 201);

    // P3-2: foreign or unknown object ids are 404 (not 200 with empty data); own ids still 200.
    const custA = (await R("POST", "/api/customers", { name: "Own customer" }, A)).data;
    const custB = (await R("POST", "/api/customers", { name: "Other tenant customer" }, B)).data;
    assert.equal((await R("GET", `/api/customers/${custA.id}/history`, undefined, A)).status, 200);
    assert.equal((await R("GET", `/api/customers/${custB.id}/history`, undefined, A)).status, 404);
    assert.equal((await R("GET", `/api/customers/${randomUUID()}/history`, undefined, A)).status, 404);
    assert.equal((await R("GET", `/api/job-costs?job_id=${randomUUID()}`, undefined, A)).status, 404);
    assert.equal((await R("GET", "/api/job-costs?job_id=not-a-uuid", undefined, A)).status, 400);
  } finally {
    await owner.end();
    await h.close();
  }
});
