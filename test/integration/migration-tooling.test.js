"use strict";
// M05 Phase H: CWF-pilot import tooling with SYNTHETIC CWF-shaped fixtures only. No real CWF data is read. Covers preview, mapping, validation, duplicate detection,
// referential integrity, dry-run, reconciliation, idempotent import, rollback and tenant-scoped export.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const fixture = () => ({
  source_label: "synthetic-cwf-shape",
  customers: [
    { customer_id: "c1", customer_name: "สมชาย ทดสอบ", phone: "081-222-3333", email: "Somchai@Example.Test", address: "99 ถนนสมมติ กรุงเทพ" },
    { customer_id: "c2", customer_name: "สมชาย (ซ้ำ)", phone: "+66812223333", email: "", address: "" },
    { customer_id: "c3", customer_name: "สมหญิง ตัวอย่าง", phone: "12345", email: "somying@example.test", address: "10 ถนนตัวอย่าง" },
    { customer_id: "c4", customer_name: "", phone: "0800000001", email: "", address: "" },
    { customer_id: "c5", customer_name: "ลูกค้าอีเมลอย่างเดียว", phone: "", email: "only@example.test", address: "" },
    { customer_id: "c6", customer_name: "ลูกค้าที่มีอยู่แล้ว", phone: "089 999 0000", email: "", address: "5 ถนนเดิม" },
  ],
  services: [{ service_code: "S1", service_name: "ล้างแอร์", price: "500", duration_min: 60 }, { service_code: "S2", service_name: "ซ่อมแอร์", price: "900.50", duration_min: 90 }],
  jobs: [
    { booking_code: "j1", customer_id: "c1", service_code: "S1", appointment_datetime: "2026-03-01T09:00:00+07:00", job_status: "เสร็จสิ้น", total_price: "1,200.50", technician_username: "tech_a", note: "ล้างแอร์ 2 เครื่อง" },
    { booking_code: "j2", customer_id: "c3", service_code: "S2", appointment_datetime: "2026-03-05", job_status: "ยกเลิก", total_price: "0" },
    { booking_code: "j3", customer_id: "c1", service_code: "S1", appointment_datetime: "2026-12-01", job_status: "รอดำเนินการ", total_price: "500" },
    { booking_code: "j4", customer_id: "c99", service_code: "S1", appointment_datetime: "2026-03-02", job_status: "เสร็จสิ้น", total_price: "500" },
    { booking_code: "j5", customer_id: "c1", service_code: "S9", appointment_datetime: "2026-03-02", job_status: "เสร็จสิ้น", total_price: "500" },
    { booking_code: "j6", customer_id: "c1", service_code: "S1", appointment_datetime: "2026-02-30", job_status: "เสร็จสิ้น", total_price: "500" },
    { booking_code: "j7", customer_id: "c1", service_code: "S1", appointment_datetime: "2026-03-09", job_status: "เสร็จสิ้น", total_price: "500" },
    { booking_code: "j8", customer_id: "c2", service_code: "S1", appointment_datetime: "2026-03-10", job_status: "เสร็จสิ้น", total_price: "800" },
    { booking_code: "j9", customer_id: "c6", service_code: "S2", appointment_datetime: "2026-03-11", job_status: "เสร็จสิ้น", total_price: "900.50" },
    { booking_code: "j1", customer_id: "c1", service_code: "S1", appointment_datetime: "2026-03-01", job_status: "เสร็จสิ้น", total_price: "1" },
  ],
  prepaid: [{ customer_id: "c1", balance: "500.00" }],
});

test("migration tooling: preview, dry-run, idempotent import, reconciliation, dedupe, integrity, isolation, rollback, export", async (t) => {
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
    const owner = await h.register("mg"), other = await h.register("mg2");
    const dispatcher = await h.invite(owner, "dispatcher", "mgd");
    const existing = await ok("POST", "/api/customers", { name: "ลูกค้าเดิมของร้าน", phone: "0899990000", email: "" }, owner);
    const count = async (table, tenant = owner.tenant_id) => (await admin.query(`SELECT count(*)::int n FROM ${table} WHERE tenant_id=$1`, [tenant])).rows[0].n;
    let preview, batch;

    await t.test("mapping is declared and marked unverified; preview validates and stores nothing", async () => {
      const m = await ok("GET", "/api/migration/mapping", undefined, owner, 200);
      assert.equal(m.verified_against_real_cwf_export, false);
      assert.match(m.prepaid, /not supported/);
      assert.equal((await req("POST", "/api/migration/preview", { payload: fixture() }, dispatcher)).status, 403, "owner/admin only");
      assert.equal((await req("POST", "/api/migration/preview", { payload: {} }, owner)).data.error, "EMPTY_PAYLOAD");
      assert.equal((await req("POST", "/api/migration/preview", { payload: { customers: "x" } }, owner)).data.error, "INVALID_PAYLOAD");
      const before = [await count("customers"), await count("sites")];
      preview = await ok("POST", "/api/migration/preview", { payload: fixture() }, owner);
      assert.deepEqual(preview.customers, { would_import: 3, match_existing: 1, duplicate_in_file: 1, already_imported: 0, rejected: 1 });
      assert.deepEqual([preview.history.would_import, preview.history.duplicate_in_file, preview.history.open_jobs_not_imported, preview.history.rejected], [5, 1, 1, 3]);
      assert.equal(preview.prepaid.not_imported, 1);
      assert.equal(preview.balanced, true, "every source row is accounted for");
      assert.deepEqual([preview.reasons.ORPHAN_CUSTOMER, preview.reasons.UNKNOWN_SERVICE, preview.reasons.INVALID_DATE, preview.reasons.MISSING_NAME, preview.reasons.PREPAID_NOT_SUPPORTED, preview.reasons.OPEN_JOB_NOT_IMPORTED], [1, 1, 1, 1, 1, 1]);
      assert.ok(preview.warnings.some((w) => w.code === "INVALID_PHONE_DROPPED" && w.key === "c3"));
      assert.deepEqual([await count("customers"), await count("sites")], before, "preview wrote nothing");
      assert.equal(await count("migration_batches"), 0);
    });

    await t.test("dry-run executes against the real constraints, reconciles, and stores nothing", async () => {
      const d = await ok("POST", "/api/migration/dry-run", { payload: fixture() }, owner);
      assert.equal(d.dry_run, true);
      assert.equal(d.reconciled, true);
      assert.equal(d.actual.customers_created, 3);
      assert.equal(d.actual.history_created, 5);
      assert.equal(await count("migration_batches"), 0);
      assert.equal(await count("migrated_history"), 0);
      assert.equal((await admin.query("SELECT count(*)::int n FROM customers WHERE tenant_id=$1 AND import_id IS NOT NULL", [owner.tenant_id])).rows[0].n, 0);
    });

    await t.test("import needs the previewed checksum, reconciles from the database, and creates no jobs, consent or balances", async () => {
      assert.equal((await req("POST", "/api/migration/import", { payload: fixture(), confirm_checksum: "0".repeat(64) }, owner)).data.error, "CHECKSUM_MISMATCH");
      const changed = fixture(); changed.customers[0].customer_name = "เปลี่ยนชื่อ";
      assert.equal((await req("POST", "/api/migration/import", { payload: changed, confirm_checksum: preview.payload_checksum }, owner)).data.error, "CHECKSUM_MISMATCH", "a payload edited after preview is refused");
      assert.equal((await req("POST", "/api/migration/import", { payload: fixture(), confirm_checksum: preview.payload_checksum }, dispatcher)).status, 403);
      const jobsBefore = await count("jobs");
      batch = await ok("POST", "/api/migration/import", { payload: fixture(), confirm_checksum: preview.payload_checksum }, owner);
      assert.equal(batch.reconciled, true);
      assert.deepEqual([batch.actual.customers_created, batch.actual.history_created], [3, 5]);
      assert.equal(await count("jobs"), jobsBefore, "history is not a live job: the calendar is untouched");
      assert.equal(await count("contact_preferences"), 0, "imported customers carry no consent");
      const c1 = (await admin.query("SELECT phone,email FROM customers WHERE tenant_id=$1 AND name='สมชาย ทดสอบ'", [owner.tenant_id])).rows[0];
      assert.deepEqual([c1.phone, c1.email], ["0812223333", "somchai@example.test"], "phone and email normalized");
      const h1 = (await admin.query("SELECT price_satang,status,technician_label,performed_on::text d FROM migrated_history WHERE tenant_id=$1 AND source_key='j1'", [owner.tenant_id])).rows[0];
      assert.deepEqual([h1.price_satang, h1.status, h1.technician_label, h1.d], [120050, "COMPLETED", "tech_a", "2026-03-01"], "money is integer satang, no floats");
      assert.equal((await admin.query("SELECT count(*)::int n FROM migrated_history WHERE tenant_id=$1 AND source_key IN ('j8')", [owner.tenant_id])).rows[0].n, 1, "a duplicate customer's job attaches to the first record");
      const j8 = (await admin.query("SELECT c.name FROM migrated_history h JOIN customers c ON c.tenant_id=h.tenant_id AND c.id=h.customer_id WHERE h.tenant_id=$1 AND h.source_key='j8'", [owner.tenant_id])).rows[0];
      assert.equal(j8.name, "สมชาย ทดสอบ");
      const j9 = (await admin.query("SELECT customer_id FROM migrated_history WHERE tenant_id=$1 AND source_key='j9'", [owner.tenant_id])).rows[0];
      assert.equal(j9.customer_id, existing.id, "matched to the existing customer by normalized phone");
      assert.equal((await admin.query("SELECT name,email FROM customers WHERE id=$1", [existing.id])).rows[0].name, "ลูกค้าเดิมของร้าน", "existing records are never overwritten");
      assert.equal((await admin.query("SELECT count(*)::int n FROM sites WHERE tenant_id=$1 AND address LIKE '%ถนนเดิม%'", [owner.tenant_id])).rows[0].n, 1, "an address not on file is added to the matched customer");
      assert.equal((await admin.query("SELECT count(*)::int n FROM audit_log WHERE tenant_id=$1 AND action='migration.imported'", [owner.tenant_id])).rows[0].n, 1);
    });

    await t.test("idempotent: the same payload cannot be imported twice; a superset imports only the new records", async () => {
      assert.equal((await req("POST", "/api/migration/import", { payload: fixture(), confirm_checksum: preview.payload_checksum }, owner)).data.error, "ALREADY_IMPORTED");
      const more = fixture();
      more.customers.push({ customer_id: "c7", customer_name: "ลูกค้าใหม่", phone: "0877776666", email: "", address: "" });
      more.jobs.push({ booking_code: "j10", customer_id: "c7", service_code: "S1", appointment_datetime: "2026-03-20", job_status: "เสร็จสิ้น", total_price: "700" });
      const p2 = await ok("POST", "/api/migration/preview", { payload: more }, owner);
      assert.deepEqual([p2.customers.would_import, p2.customers.already_imported, p2.history.would_import, p2.history.already_imported], [1, 4, 1, 5], "already-imported (and already-matched) source keys are skipped, not duplicated");
      const b2 = await ok("POST", "/api/migration/import", { payload: more, confirm_checksum: p2.payload_checksum }, owner);
      assert.equal(b2.reconciled, true);
      assert.equal((await admin.query("SELECT count(*)::int n FROM customers WHERE tenant_id=$1 AND name='สมชาย ทดสอบ'", [owner.tenant_id])).rows[0].n, 1, "no duplicate customer");
      assert.equal(await count("migrated_history"), 6);
      t.second = b2.batch_id;
    });

    await t.test("isolation and roles: another tenant sees nothing and can import the same file independently; history is readable by staff only", async () => {
      assert.deepEqual(await ok("GET", "/api/migration/batches", undefined, other, 200), []);
      assert.equal((await req("GET", `/api/migration/batches/${batch.batch_id}`, undefined, other)).status, 404);
      assert.equal((await req("POST", `/api/migration/batches/${batch.batch_id}/rollback`, { reason: "x1" }, other)).status, 404);
      assert.deepEqual(await ok("GET", "/api/migration/history", undefined, other, 200), []);
      assert.equal((await ok("GET", "/api/migration/history", undefined, dispatcher, 200)).length, 6);
      const pv = await ok("POST", "/api/migration/preview", { payload: fixture() }, other);
      assert.equal(pv.customers.match_existing, 0, "matching never looks at another tenant's customers");
      const imp = await ok("POST", "/api/migration/import", { payload: fixture(), confirm_checksum: pv.payload_checksum }, other);
      assert.equal(imp.reconciled, true);
      assert.equal(await count("migrated_history", other.tenant_id), 5);
      assert.equal(await count("migrated_history"), 6, "the first tenant is unaffected");
    });

    await t.test("export is tenant-scoped and carries migrated history; credentials never appear", async () => {
      const ex = await ok("GET", "/api/export", undefined, owner, 200);
      assert.equal(ex.migrated_history.length, 6);
      assert.ok(ex.documents && ex.payments && ex.warranties);
      assert.equal(ex.customers.every((c) => c.tenant_id === owner.tenant_id), true);
      assert.equal(JSON.stringify(ex).includes("password"), false);
      assert.match(ex.export_note, /Excluded: credentials/);
      assert.equal((await req("GET", "/api/export", undefined, dispatcher)).status, 403);
    });

    await t.test("rollback is blocked while later records depend on the import, and changes nothing when blocked", async () => {
      await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
      const svc = await ok("POST", "/api/services", { name: "บริการ", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
      const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
      const tech = await h.invite(owner, "technician", "mgt");
      await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
      const c7 = (await admin.query("SELECT id FROM customers WHERE tenant_id=$1 AND name='ลูกค้าใหม่'", [owner.tenant_id])).rows[0].id;
      const site = await ok("POST", "/api/sites", { name: "สถานที่ใหม่", address: "Synthetic", customer_id: c7 }, owner);
      await ok("POST", "/api/jobs", { date: day(5), minute: 600, site_id: site.id, customer_id: c7, items: [{ service_id: svc.id, quantity: 1 }], technician_id: tech.user_id }, owner);
      assert.equal((await req("POST", `/api/migration/batches/${t.second}/rollback`, { reason: "ทดสอบ" }, owner)).data.error, "ROLLBACK_BLOCKED");
      assert.equal(await count("migrated_history"), 6, "nothing was removed");
      assert.equal((await admin.query("SELECT status FROM migration_batches WHERE id=$1", [t.second])).rows[0].status, "IMPORTED");
    });

    await t.test("rollback is also blocked when a later batch matched the batch's customers", async () => {
      assert.equal((await req("POST", `/api/migration/batches/${batch.batch_id}/rollback`, { reason: "ทดสอบ" }, owner)).data.error, "ROLLBACK_BLOCKED");
      assert.equal(await count("migrated_history"), 6, "nothing was removed");
    });

    await t.test("rollback removes only what the batch created; matched customers survive; the file can be imported again", async () => {
      const third = await h.register("mg3");
      const keep = await ok("POST", "/api/customers", { name: "ลูกค้าเดิม ร้านที่สาม", phone: "0899990000", email: "" }, third);
      const pv = await ok("POST", "/api/migration/preview", { payload: fixture() }, third);
      assert.equal(pv.customers.match_existing, 1);
      const imp = await ok("POST", "/api/migration/import", { payload: fixture(), confirm_checksum: pv.payload_checksum }, third);
      assert.equal(imp.reconciled, true);
      assert.equal((await req("POST", `/api/migration/batches/${imp.batch_id}/rollback`, {}, third)).status, 400, "a reason is required");
      const r = await ok("POST", `/api/migration/batches/${imp.batch_id}/rollback`, { reason: "ทดสอบย้อนกลับ" }, third);
      assert.equal(r.status, "ROLLED_BACK");
      assert.equal((await admin.query("SELECT count(*)::int n FROM customers WHERE id=$1", [keep.id])).rows[0].n, 1, "the matched existing customer is untouched");
      assert.equal(await count("migrated_history", third.tenant_id), 0);
      assert.equal(await count("customers", third.tenant_id), 1, "only the pre-existing customer remains");
      assert.equal((await admin.query("SELECT count(*)::int n FROM sites WHERE tenant_id=$1 AND address LIKE '%ถนนเดิม%'", [third.tenant_id])).rows[0].n, 0, "the site the batch added is removed too");
      assert.equal((await req("POST", `/api/migration/batches/${imp.batch_id}/rollback`, { reason: "again" }, third)).data.error, "BATCH_STATE_INVALID");
      const pv2 = await ok("POST", "/api/migration/preview", { payload: fixture() }, third);
      assert.equal(pv2.customers.would_import, 3, "rolled-back keys are free to import again");
      const again = await ok("POST", "/api/migration/import", { payload: fixture(), confirm_checksum: pv2.payload_checksum }, third);
      assert.equal(again.reconciled, true);
      assert.equal((await admin.query("SELECT count(*)::int n FROM audit_log WHERE tenant_id=$1 AND action='migration.rolled_back'", [third.tenant_id])).rows[0].n, 1);
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
