"use strict";
// M02 Phase E: quotations, invoices, receipts, payments on a real PostgreSQL database. Expected amounts are worked by hand.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const year = new Date().getUTCFullYear();
test("finance documents: integer satang, approved snapshots, VAT rules, manual payments, immutability", async (t) => {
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
    const owner = await h.register("fin");
    const other = await h.register("fin2");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await ok("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
    const tech = await h.invite(owner, "technician", "ft");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
    const accountant = await h.invite(owner, "accountant", "fa");
    const dispatcher = await h.invite(owner, "dispatcher", "fd");
    const login = await h.invite(owner, "customer", "fc");
    const customer = await ok("POST", "/api/customers", { user_id: login.user_id, name: "คุณสมหญิง", phone: "0811111111", email: "somying@example.test" }, owner);
    const login2 = await h.invite(owner, "customer", "fc2");
    await ok("POST", "/api/customers", { user_id: login2.user_id, name: "ลูกค้ารายอื่น" }, owner);
    const site = await ok("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: customer.id }, owner);
    const items = [{ service_id: svc.id, quantity: 1 }];
    let offset = 3;
    const billableJob = async () => {
      const date = day(offset++);
      const quote = await ok("POST", "/api/availability", { date, items }, owner);
      const job = await ok("POST", "/api/jobs", { date, minute: 600, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: quote.quote_fingerprint, technician_id: tech.user_id }, owner);
      await admin.query("UPDATE jobs SET state='ACCEPTED' WHERE id=$1", [job.id]); // fixture: lifecycle transitions are covered by workflow tests
      return job;
    };
    const invoiceFor = (job, extra = {}, s = accountant) => req("POST", "/api/invoices", { job_id: job.id, ...extra }, s);

    await t.test("non-VAT business: invoice equals the approved price snapshot; discount is explicit; tax documents are refused", async () => {
      const job = await billableJob();
      await ok("PATCH", `/api/services/${svc.id}`, { name: "ล้างแอร์", price_satang: 90000, first_min: 60, additional_min: 30, version: svc.version }, owner, 200).catch(() => {});
      const r = await invoiceFor(job);
      assert.equal(r.status, 201, JSON.stringify(r.data));
      assert.deepEqual([r.data.kind, r.data.status, r.data.vat_mode, r.data.vat_satang, r.data.subtotal_satang, r.data.total_satang], ["INVOICE", "ISSUED", "NONE", 0, 50000, 50000], "price changes after booking never reach the invoice");
      assert.equal(r.data.number, `INV${year}-000001`);
      assert.equal(r.data.seller.name, "Synthetic tenant fin");
      assert.equal((await invoiceFor(job)).status >= 400, true, "one live invoice per job");
      assert.equal((await invoiceFor(await billableJob(), { kind: "TAX_INVOICE" })).data.error, "TAX_DOCUMENT_NOT_AUTHORIZED");
      const withDiscount = await invoiceFor(await billableJob(), { discount_satang: 5000, discount_reason: "ลูกค้าประจำ" });
      assert.deepEqual([withDiscount.data.discount_satang, withDiscount.data.total_satang, withDiscount.data.number], [5000, 45000, `INV${year}-000002`]);
      assert.equal((await invoiceFor(await billableJob(), { discount_satang: 5000 })).data.error, "DISCOUNT_REASON_REQUIRED");
      assert.equal((await invoiceFor(await billableJob(), { discount_satang: 50001, discount_reason: "x" })).data.error, "DISCOUNT_EXCEEDS_SUBTOTAL");
      assert.equal((await invoiceFor(job, {}, tech)).status, 403);
      assert.equal((await invoiceFor(job, {}, login)).status, 403);
      t.invoice = withDiscount.data;
    });

    await t.test("manual payments: receipts, balances, refunds, no over-collection under concurrency, idempotent retries", async () => {
      const invoice = t.invoice; // total 45000
      const pay = (amount, key = randomUUID(), s = accountant) => h.request("POST", "/api/payments", { invoice_id: invoice.id, amount_satang: amount, method: "BANK_TRANSFER", reference: "SYN-1" }, s, { "Idempotency-Key": key });
      const first = await pay(20000);
      assert.equal(first.status, 201, JSON.stringify(first.data));
      assert.deepEqual([first.data.receipt.kind, first.data.receipt.total_satang, first.data.receipt.number, first.data.receipt.related_document_id], ["RECEIPT", 20000, `RC${year}-000001`, invoice.id]);
      let detail = await ok("GET", `/api/documents/${invoice.id}`, undefined, accountant, 200);
      assert.deepEqual([detail.paid_satang, detail.balance_satang], [20000, 25000]);
      const key = randomUUID();
      const a = await pay(1000, key), b = await pay(1000, key);
      assert.deepEqual([a.status, b.status, b.data.payment.id === a.data.payment.id], [201, 201, true], "retry replays the same result");
      assert.equal((await admin.query("SELECT count(*)::int n FROM payments WHERE invoice_id=$1", [invoice.id])).rows[0].n, 2);
      assert.equal((await h.request("POST", "/api/payments", { invoice_id: invoice.id, amount_satang: 5, method: "CASH" }, accountant, { "Idempotency-Key": key })).data.error, "IDEMPOTENCY_CONFLICT");
      assert.equal((await pay(24001)).data.error, "PAYMENT_EXCEEDS_BALANCE", "24001 > balance 24000");
      const race = await Promise.all([1, 2, 3, 4, 5].map(() => pay(24000)));
      assert.deepEqual(race.map((r) => r.status).sort(), [201, 409, 409, 409, 409], "exactly one concurrent payment wins");
      detail = await ok("GET", `/api/documents/${invoice.id}`, undefined, accountant, 200);
      assert.deepEqual([detail.paid_satang, detail.balance_satang], [45000, 0]);
      const refund = (id, amount, s = accountant) => h.request("POST", `/api/payments/${id}/refund`, { amount_satang: amount, reason: "ลูกค้ายกเลิกบางส่วน" }, s, { "Idempotency-Key": randomUUID() });
      const r1 = await refund(first.data.payment.id, 5000);
      assert.equal(r1.status, 201, JSON.stringify(r1.data));
      assert.equal((await refund(first.data.payment.id, 15001)).data.error, "REFUND_EXCEEDS_PAYMENT", "20000 paid, 5000 refunded");
      assert.equal((await refund(first.data.payment.id, 15000)).status, 201);
      assert.equal((await refund(first.data.payment.id, 1)).data.error, "REFUND_EXCEEDS_PAYMENT");
      assert.equal((await refund(first.data.payment.id, 1, dispatcher)).status, 403);
      detail = await ok("GET", `/api/documents/${invoice.id}`, undefined, accountant, 200);
      assert.deepEqual([detail.paid_satang, detail.balance_satang], [25000, 20000]);
      assert.deepEqual(detail.payments.map((p) => `${p.kind}:${p.amount_satang}`), ["PAYMENT:20000", "PAYMENT:1000", "PAYMENT:24000", "REFUND:5000", "REFUND:15000"]);
      assert.ok(detail.events.some((e) => e.action === "payment.refunded"));
      const receivables = await ok("GET", "/api/finance/receivables", undefined, dispatcher, 200);
      assert.ok(receivables.total_outstanding_satang >= 20000);
      assert.equal(receivables.invoices.find((i) => i.id === invoice.id).balance_satang, 20000);
      assert.equal((await h.request("POST", `/api/documents/${invoice.id}/void`, { reason: "ผิดพลาด" }, accountant, { "Idempotency-Key": randomUUID() })).data.error, "REFUND_BEFORE_VOID");
    });

    await t.test("void: only after money is returned; a new invoice can then replace it", async () => {
      const job = await billableJob();
      const inv = (await invoiceFor(job)).data;
      const p = await ok("POST", "/api/payments", { invoice_id: inv.id, amount_satang: 50000, method: "CASH" }, accountant);
      await ok("POST", `/api/payments/${p.payment.id}/refund`, { amount_satang: 50000, reason: "ยกเลิกงาน" }, accountant);
      const voided = await ok("POST", `/api/documents/${inv.id}/void`, { reason: "ออกผิดงาน" }, accountant);
      assert.equal(voided.status, "VOID");
      assert.equal((await req("POST", "/api/payments", { invoice_id: inv.id, amount_satang: 1, method: "CASH" }, accountant)).status, 409, "no payment on a void invoice");
      const second = await invoiceFor(job);
      assert.equal(second.status, 201, "the void invoice no longer blocks billing");
      assert.notEqual(second.data.number, inv.number);
    });

    await t.test("VAT-registered business: profile must be complete and valid; VAT is extracted without changing the price", async () => {
      const put = (b, s = owner) => h.request("PUT", "/api/finance-settings", b, s);
      assert.equal((await put({ legal_name: "บริษัท ทดสอบ จำกัด", vat_registered: true })).data.error, "TAX_PROFILE_INCOMPLETE");
      assert.equal((await put({ legal_name: "บริษัท ทดสอบ จำกัด", address: "1 ถนนทดสอบ", tax_id: "1101700230703", vat_registered: true })).data.error, "INVALID_TAX_ID");
      assert.equal((await put({ legal_name: "x", vat_registered: false }, accountant)).status, 403);
      const saved = await put({ legal_name: "บริษัท ทดสอบ จำกัด", address: "1 ถนนทดสอบ", tax_id: "1101700230708", vat_registered: true, prefixes: { TAX_INVOICE: "tx" } });
      assert.deepEqual([saved.status, saved.data.vat_registered, saved.data.tax_ready], [200, true, true], JSON.stringify(saved.data));
      // Tax documents stay blocked until the platform records accounting/legal approval (the runtime role cannot set it).
      assert.equal((await invoiceFor(await billableJob())).data.error, "TAX_DOCUMENTS_NOT_APPROVED");
      await assert.rejects(h.tenantTx(owner, (c) => c.query("UPDATE finance_settings SET tax_documents_approved=true")), { code: "42501" });
      await admin.query("UPDATE finance_settings SET tax_documents_approved=true WHERE tenant_id=$1", [owner.tenant_id]); // platform-side fixture
      const job = await billableJob();
      await admin.query("UPDATE jobs SET price_satang=123400, snapshot=jsonb_set(snapshot,'{lines,0,unit_price_satang}','123400') WHERE id=$1", [job.id]);
      const r = await invoiceFor(job);
      assert.equal(r.status, 201, JSON.stringify(r.data));
      assert.deepEqual([r.data.kind, r.data.vat_mode, r.data.vat_rate_bp, r.data.vat_satang, r.data.total_satang, r.data.number], ["TAX_INVOICE", "INCLUSIVE", 700, 8073, 123400, `TX${year}-000001`]);
      assert.equal(r.data.total_satang - r.data.vat_satang, 115327, "net revenue worked by hand: 123400 - 8073");
      assert.equal(r.data.seller.tax_id, "1101700230708");
      const receipt = (await ok("POST", "/api/payments", { invoice_id: r.data.id, amount_satang: 123400, method: "PROMPTPAY_MANUAL" }, accountant)).receipt;
      assert.deepEqual([receipt.vat_mode, receipt.vat_satang], ["NONE", 0], "receipts never double-count VAT");
      await put({ legal_name: "ชื่อใหม่", address: "ที่อยู่ใหม่", tax_id: "1101700230708", vat_registered: true });
      assert.equal((await ok("GET", `/api/documents/${r.data.id}`, undefined, accountant, 200)).seller.name, "บริษัท ทดสอบ จำกัด", "issued documents keep their seller snapshot");
      const broken = await put({ vat_registered: false });
      assert.equal(broken.status, 200);
      const plain = await invoiceFor(await billableJob());
      assert.equal(plain.data.kind, "INVOICE", "turning VAT off stops tax invoices; old ones are untouched");
    });

    await t.test("database enforces totals, immutability and append-only history", async () => {
      const doc = (await admin.query("SELECT * FROM documents WHERE kind='INVOICE' AND tenant_id=$1 LIMIT 1", [owner.tenant_id])).rows[0];
      for (const sql of ["UPDATE documents SET total_satang=1", "UPDATE documents SET lines='[]'::jsonb", "UPDATE documents SET number='X'", "UPDATE documents SET buyer='{}'::jsonb"])
        await assert.rejects(admin.query(sql + " WHERE id=$1", [doc.id]), (e) => ["23514", "DOCUMENT_IMMUTABLE"].some((x) => e.code === x || e.message.includes(x)), sql);
      await assert.rejects(admin.query("INSERT INTO documents(tenant_id,kind,number,status,customer_id,seller,buyer,lines,subtotal_satang,total_satang,vat_mode,issued_by) VALUES($1,'INVOICE','BAD-1','ISSUED',$2,'{}','{}','[{\"description\":\"x\",\"qty\":1,\"unit_satang\":100,\"amount_satang\":100}]',100,99,'NONE',$3)", [owner.tenant_id, customer.id, owner.user_id]), { code: "23514" }, "total must equal subtotal - discount + adjustment");
      await assert.rejects(admin.query("INSERT INTO documents(tenant_id,kind,number,status,customer_id,seller,buyer,lines,subtotal_satang,total_satang,vat_mode,vat_satang,vat_rate_bp,issued_by) VALUES($1,'INVOICE','BAD-2','ISSUED',$2,'{}','{}','[{\"description\":\"x\",\"qty\":1,\"unit_satang\":10700,\"amount_satang\":10700}]',10700,10700,'INCLUSIVE',701,700,$3)", [owner.tenant_id, customer.id, owner.user_id]), { code: "23514" }, "VAT must be the exact extraction");
      await assert.rejects(admin.query("INSERT INTO documents(tenant_id,kind,number,status,customer_id,seller,buyer,lines,subtotal_satang,total_satang,vat_mode,issued_by) VALUES($1,'INVOICE','BAD-3','ISSUED',$2,'{}','{}','[{\"description\":\"x\",\"qty\":2,\"unit_satang\":100,\"amount_satang\":150}]',150,150,'NONE',$3)", [owner.tenant_id, customer.id, owner.user_id]), /DOCUMENT_TOTALS_INCONSISTENT/, "line arithmetic is checked");
      const voidId = (await admin.query("SELECT id FROM documents WHERE status='VOID' AND tenant_id=$1", [owner.tenant_id])).rows[0].id;
      await assert.rejects(admin.query("UPDATE documents SET status='ISSUED' WHERE id=$1", [voidId]), /DOCUMENT_STATE_FINAL/);
      for (const sql of ["DELETE FROM documents", "DELETE FROM payments", "UPDATE payments SET amount_satang=1", "DELETE FROM document_events", "UPDATE document_events SET action='x'"])
        await assert.rejects(h.tenantTx(owner, (c) => c.query(sql)), { code: "42501" }, sql);
      assert.deepEqual((await h.tenantTx(other, (c) => c.query("SELECT (SELECT count(*) FROM documents)::int d,(SELECT count(*) FROM payments)::int p,(SELECT count(*) FROM finance_settings)::int s"))).rows[0], { d: 0, p: 0, s: 0 }, "tenant isolation");
      assert.deepEqual((await ok("GET", "/api/documents", undefined, other, 200)), []);
    });

    await t.test("quotations: revisions, customer approval, expiry; approved amounts are never silently replaced", async () => {
      const quote = (b = {}, s = accountant) => h.request("POST", "/api/quotations", { customer_id: customer.id, lines: [{ description: "เปลี่ยนคอมเพรสเซอร์", qty: 2, unit_satang: 150000 }, { description: "ค่าแรง", qty: 1, unit_satang: 50000 }], ...b }, s, { "Idempotency-Key": randomUUID() });
      const q1 = await quote({ valid_until: day(10) });
      assert.equal(q1.status, 201, JSON.stringify(q1.data));
      assert.deepEqual([q1.data.kind, q1.data.subtotal_satang, q1.data.total_satang, q1.data.revision, q1.data.status], ["QUOTATION", 350000, 350000, 1, "ISSUED"]);
      assert.equal((await quote({}, login)).status, 403, "customers cannot issue quotations");
      assert.equal((await quote({ lines: [{ description: "x", qty: 0, unit_satang: 1 }] })).status, 400);
      assert.equal((await quote({ lines: [{ description: "x", qty: 1, unit_satang: 1.5 }] })).status, 400, "satang are integers");
      const inbox = await ok("GET", "/api/notifications", undefined, login, 200);
      assert.ok(inbox.some((n) => n.event_type === "document.available" && n.body.includes(q1.data.number)), "customer notified when the document is available");
      assert.equal((await ok("GET", `/api/documents/${q1.data.id}`, undefined, login, 200)).events.length, 0, "customers do not see internal history");
      assert.equal((await h.request("GET", `/api/documents/${q1.data.id}`, undefined, login2)).status, 404, "another customer cannot read it");
      assert.equal((await h.request("GET", `/api/documents/${q1.data.id}`, undefined, tech)).status, 403);
      assert.equal((await ok("GET", "/api/documents", undefined, login2, 200)).length, 0);
      const decide = (id, decision, s = login, note) => h.request("POST", `/api/documents/${id}/decision`, { decision, ...(note ? { note } : {}) }, s, { "Idempotency-Key": randomUUID() });
      assert.equal((await decide(q1.data.id, "APPROVED", login2)).status, 404);
      assert.equal((await decide(q1.data.id, "APPROVED", accountant)).data.error, "DECISION_NOTE_REQUIRED", "staff recording a decision must explain it");
      const approved = await decide(q1.data.id, "APPROVED");
      assert.deepEqual([approved.status, approved.data.status, approved.data.decided_by], [201, "APPROVED", login.user_id]);
      assert.equal((await decide(q1.data.id, "REJECTED")).data.error, "DOCUMENT_NOT_PENDING");
      const q2 = await quote({ supersedes: q1.data.id, lines: [{ description: "เปลี่ยนคอมเพรสเซอร์", qty: 2, unit_satang: 160000 }, { description: "ค่าแรง", qty: 1, unit_satang: 50000 }], valid_until: day(10) });
      assert.deepEqual([q2.status, q2.data.revision, q2.data.parent_id, q2.data.total_satang], [201, 2, q1.data.id, 370000]);
      assert.equal((await admin.query("SELECT status FROM documents WHERE id=$1", [q1.data.id])).rows[0].status, "APPROVED", "the approved amount stays in force until the revision is approved");
      assert.equal((await quote({ supersedes: q1.data.id })).status >= 400, true, "only one live revision at a time");
      await decide(q2.data.id, "APPROVED");
      assert.equal((await admin.query("SELECT status FROM documents WHERE id=$1", [q1.data.id])).rows[0].status, "SUPERSEDED");
      assert.equal((await quote({ supersedes: q1.data.id })).data.error, "QUOTATION_NOT_REVISABLE");
      const history = (await ok("GET", `/api/documents/${q1.data.id}`, undefined, owner, 200)).events.map((e) => e.action);
      assert.deepEqual(history, ["quotation.issued", "quotation.approved", "quotation.revision_issued", "quotation.superseded"]);
      const stale = await quote({ valid_until: day(-1) });
      assert.equal((await decide(stale.data.id, "APPROVED")).data.error, "QUOTATION_EXPIRED");
      assert.equal((await decide(stale.data.id, "REJECTED")).data.status, "REJECTED");
      const direct = await h.tenantTx(login, (c) => c.query("UPDATE documents SET status='VOID' WHERE id=$1", [q2.data.id])).catch((e) => e);
      assert.match(String(direct.message), /DOCUMENT_STATE_FORBIDDEN/, "customers cannot void documents even by direct SQL");
      t.approved = q2.data;
    });

    await t.test("an invoice may exceed the approved job price only through the customer's approved quotation, once", async () => {
      const job = await billableJob();
      const approved = t.approved; // total 370000, APPROVED
      const bad = await invoiceFor(job, { adjustment: { quotation_id: approved.id, amount_satang: approved.total_satang + 1 } });
      assert.equal(bad.status, 400, "cannot claim more than the quotation");
      const r = await invoiceFor(job, { adjustment: { quotation_id: approved.id, amount_satang: 370000 } });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      assert.deepEqual([r.data.subtotal_satang, r.data.adjustment_satang, r.data.total_satang, r.data.source_quotation_id], [50000, 370000, 420000, approved.id]);
      const again = await invoiceFor(await billableJob(), { adjustment: { quotation_id: approved.id, amount_satang: 1 } });
      assert.equal(again.status >= 400, true, "an approved quotation is consumed once");
      const pending = await h.request("POST", "/api/quotations", { customer_id: customer.id, lines: [{ description: "x", qty: 1, unit_satang: 1000 }] }, accountant, { "Idempotency-Key": randomUUID() });
      assert.equal((await invoiceFor(await billableJob(), { adjustment: { quotation_id: pending.data.id, amount_satang: 1000 } })).data.error, "ADJUSTMENT_NOT_APPROVED");
      const unbilled = await ok("POST", "/api/jobs", { date: day(offset++), minute: 600, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: (await ok("POST", "/api/availability", { date: day(offset - 1), items }, owner)).quote_fingerprint, technician_id: tech.user_id }, owner);
      assert.equal((await invoiceFor(unbilled)).data.error, "JOB_NOT_BILLABLE", "only completed jobs are invoiced");
    });
  } finally {
    await h.close();
    await admin.end();
  }
});
