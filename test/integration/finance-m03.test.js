"use strict";
// M03 Phase A: credit notes, VAT-exclusive documents, server-generated PDF, tax gate. Expected amounts are worked by hand.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
test("credit notes, VAT modes and PDF downloads keep the books consistent", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s, key = randomUUID()) => h.request(m, p, b, s, { "Idempotency-Key": key });
  const ok = async (m, p, b, s, status = 201) => {
    const r = await req(m, p, b, s);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const fetchPdf = async (id, s) => {
    const r = await fetch(`${require("../../server/config").config().origin}/api/documents/${id}/pdf`, { headers: { Cookie: s.cookie } });
    return { status: r.status, headers: r.headers, body: Buffer.from(await r.arrayBuffer()) };
  };
  try {
    await admin.query("DELETE FROM auth_limits");
    const owner = await h.register("fm3");
    const other = await h.register("fm3b");
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await ok("POST", "/api/services", { name: "ล้างแอร์", price_satang: 100000, first_min: 60, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "B", address: "Synthetic" }, owner);
    const tech = await h.invite(owner, "technician", "m3t");
    await ok("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
    const accountant = await h.invite(owner, "accountant", "m3a");
    const dispatcher = await h.invite(owner, "dispatcher", "m3d");
    const login = await h.invite(owner, "customer", "m3c");
    const login2 = await h.invite(owner, "customer", "m3c2");
    const customer = await ok("POST", "/api/customers", { user_id: login.user_id, name: "คุณสมชาย", phone: "0811111111" }, owner);
    await ok("POST", "/api/customers", { user_id: login2.user_id, name: "ลูกค้ารายอื่น" }, owner);
    const site = await ok("POST", "/api/sites", { name: "S", address: "Synthetic", customer_id: customer.id }, owner);
    const items = [{ service_id: svc.id, quantity: 1 }];
    let offset = 3;
    const billableJob = async () => {
      const date = day(offset++);
      const quote = await ok("POST", "/api/availability", { date, items }, owner);
      const job = await ok("POST", "/api/jobs", { date, minute: 600, site_id: site.id, customer_id: customer.id, items, quote_fingerprint: quote.quote_fingerprint, technician_id: tech.user_id }, owner);
      await admin.query("UPDATE jobs SET state='ACCEPTED' WHERE id=$1", [job.id]);
      return job;
    };
    const invoiceFor = (job, extra = {}) => req("POST", "/api/invoices", { job_id: job.id, ...extra }, accountant);
    const credit = (invoice, lines, reason = "ลูกค้าคืนสินค้า", s = accountant) => req("POST", "/api/credit-notes", { invoice_id: invoice.id, lines, reason }, s);
    const detail = (id, s = accountant) => ok("GET", `/api/documents/${id}`, undefined, s, 200);

    await t.test("non-VAT credit note reduces the balance, never edits the invoice, and bounds payments", async () => {
      const inv = (await invoiceFor(await billableJob())).data; // 100000
      assert.equal(inv.total_satang, 100000);
      const c1 = await credit(inv, [{ description: "ส่วนลดย้อนหลัง", qty: 1, unit_satang: 30000 }]);
      assert.equal(c1.status, 201, JSON.stringify(c1.data));
      assert.deepEqual([c1.data.kind, c1.data.total_satang, c1.data.vat_mode, c1.data.related_document_id, c1.data.number], ["CREDIT_NOTE", 30000, "NONE", inv.id, `CN${new Date().getUTCFullYear()}-000001`]);
      let d = await detail(inv.id);
      assert.deepEqual([d.total_satang, d.credited_satang, d.balance_satang, d.credit_notes.length], [100000, 30000, 70000, 1], "the invoice total is unchanged; the balance shows the credit");
      assert.equal((await req("POST", "/api/payments", { invoice_id: inv.id, amount_satang: 70001, method: "CASH" }, accountant)).data.error, "PAYMENT_EXCEEDS_BALANCE", "payments are limited to what is still owed");
      const paid = await ok("POST", "/api/payments", { invoice_id: inv.id, amount_satang: 50000, method: "CASH" }, accountant);
      assert.equal((await credit(inv, [{ description: "เกินยอด", qty: 1, unit_satang: 70001 }])).data.error, "CREDIT_EXCEEDS_INVOICE", "100000 - 30000 already credited");
      const c2 = await credit(inv, [{ description: "ส่วนที่เหลือ", qty: 1, unit_satang: 70000 }]);
      assert.equal(c2.status, 201);
      d = await detail(inv.id);
      assert.deepEqual([d.credited_satang, d.paid_satang, d.balance_satang], [100000, 50000, -50000], "paid 50000 against a fully credited invoice leaves 50000 to return");
      await ok("POST", `/api/payments/${paid.payment.id}/refund`, { amount_satang: 50000, reason: "คืนเงินตามใบลดหนี้" }, accountant);
      d = await detail(inv.id);
      assert.deepEqual([d.paid_satang, d.balance_satang], [0, 0]);
      const recv = await ok("GET", "/api/finance/receivables", undefined, dispatcher, 200);
      assert.ok(!recv.invoices.some((i) => i.id === inv.id), "a fully credited invoice is not a receivable");
      assert.equal((await req("POST", `/api/documents/${inv.id}/void`, { reason: "x" }, accountant)).data.error, "CREDIT_NOTES_EXIST");
      for (const sql of ["UPDATE documents SET total_satang=1", "UPDATE documents SET credit_reason='x'"])
        await assert.rejects(admin.query(sql + " WHERE id=$1", [c1.data.id]), /DOCUMENT_IMMUTABLE|23514/, sql);
      assert.equal((await credit(inv, [{ description: "x", qty: 1, unit_satang: 1 }], "x", dispatcher)).status, 403);
      assert.equal((await credit(inv, [{ description: "x", qty: 1, unit_satang: 1 }], "x", login)).status, 403);
      t.invoice = inv;
    });

    await t.test("credit notes lower revenue in job profit (net of VAT-free credit) and refuse other tenants' invoices", async () => {
      const job = await billableJob();
      const inv = (await invoiceFor(job)).data;
      await credit(inv, [{ description: "ลดหนี้", qty: 1, unit_satang: 20000 }]);
      const p = await ok("GET", `/api/finance/jobs/${job.id}/profit`, undefined, accountant, 200);
      assert.deepEqual([p.revenue.net_revenue_satang, p.revenue.credited_satang, p.gross_profit_satang, p.receivable_satang], [80000, 20000, 80000, 80000]);
      assert.equal((await req("POST", "/api/credit-notes", { invoice_id: inv.id, lines: [{ description: "x", qty: 1, unit_satang: 1 }], reason: "x" }, other)).status, 404);
      assert.equal((await credit(inv, [], "ไม่มีรายการ")).status, 400);
      assert.equal((await credit(inv, [{ description: "x", qty: 1, unit_satang: 1 }], "")).status, 400, "a reason is mandatory");
    });

    await t.test("VAT tax documents are gated: profile, valid taxpayer id and platform approval", async () => {
      await ok("PUT", "/api/finance-settings", { legal_name: "บริษัท ทดสอบ จำกัด", address: "1 ถนนทดสอบ", tax_id: "1101700230708", vat_registered: true }, owner, 200);
      const job = await billableJob();
      assert.equal((await invoiceFor(job)).data.error, "TAX_DOCUMENTS_NOT_APPROVED");
      await admin.query("UPDATE finance_settings SET tax_documents_approved=true WHERE tenant_id=$1", [owner.tenant_id]);
      const inv = (await invoiceFor(job)).data; // TAX_INVOICE, 100000 incl. 7% -> VAT 6542
      assert.deepEqual([inv.kind, inv.vat_mode, inv.vat_satang, inv.total_satang], ["TAX_INVOICE", "INCLUSIVE", 6542, 100000]);
      const c = (await credit(inv, [{ description: "ลดหนี้บางส่วน", qty: 1, unit_satang: 53500 }])).data; // VAT 535*7/107 = 3500
      assert.deepEqual([c.vat_mode, c.vat_satang, c.total_satang], ["INCLUSIVE", 3500, 53500], "VAT on the credit note follows the invoice rule");
      const p = await ok("GET", `/api/finance/jobs/${job.id}/profit`, undefined, accountant, 200);
      // net = (100000-6542) - (53500-3500) = 93458 - 50000 = 43458
      assert.deepEqual([p.revenue.net_revenue_satang, p.revenue.vat_satang], [43458, 3042]);
      await admin.query("UPDATE finance_settings SET tax_documents_approved=false WHERE tenant_id=$1", [owner.tenant_id]);
      assert.equal((await credit(inv, [{ description: "x", qty: 1, unit_satang: 100 }])).data.error, "TAX_DOCUMENTS_NOT_APPROVED", "tax credit notes are gated too");
      await admin.query("UPDATE finance_settings SET tax_documents_approved=true WHERE tenant_id=$1", [owner.tenant_id]);
      t.taxInvoice = inv;
    });

    await t.test("VAT-exclusive quotations add VAT on top and are verified by the database; job invoices refuse it", async () => {
      assert.equal((await h.request("PUT", "/api/finance-settings", { prices_include_vat: "no" }, owner)).status, 400);
      const full = { legal_name: "บริษัท ทดสอบ จำกัด", address: "1 ถนนทดสอบ", tax_id: "1101700230708", vat_registered: true };
      await ok("PUT", "/api/finance-settings", { ...full, prices_include_vat: false }, owner, 200);
      const q = await ok("POST", "/api/quotations", { customer_id: customer.id, lines: [{ description: "ติดตั้งแอร์", qty: 1, unit_satang: 1234500 }] }, accountant);
      // base 1234500; VAT 7% = 86415; total 1320915
      assert.deepEqual([q.vat_mode, q.subtotal_satang, q.vat_satang, q.total_satang], ["EXCLUSIVE", 1234500, 86415, 1320915]);
      await assert.rejects(admin.query("UPDATE documents SET vat_satang=1 WHERE id=$1", [q.id]), /DOCUMENT_IMMUTABLE|23514/);
      await assert.rejects(admin.query("INSERT INTO documents(tenant_id,kind,number,status,customer_id,seller,buyer,lines,subtotal_satang,total_satang,vat_mode,vat_satang,vat_rate_bp,issued_by) VALUES($1,'QUOTATION','BAD-X','ISSUED',$2,'{}','{}','[{\"description\":\"x\",\"qty\":1,\"unit_satang\":1000,\"amount_satang\":1000}]',1000,1070,'EXCLUSIVE',71,700,$3)", [owner.tenant_id, customer.id, owner.user_id]), { code: "23514" }, "exclusive VAT must be the exact addition");
      assert.equal((await invoiceFor(await billableJob())).data.error, "VAT_EXCLUSIVE_JOB_PRICING_UNSUPPORTED", "adding VAT on top of the approved booking price is refused");
      await ok("PUT", "/api/finance-settings", { ...full, prices_include_vat: true }, owner, 200);
    });

    await t.test("PDF download: tenant-scoped, owner-only for customers, audited, never cached; Thai multi-page layout", async () => {
      const inv = t.taxInvoice;
      const r = await fetchPdf(inv.id, accountant);
      assert.equal(r.status, 200);
      assert.deepEqual([r.headers.get("content-type"), r.headers.get("cache-control"), r.headers.get("x-content-type-options")], ["application/pdf", "no-store", "nosniff"]);
      assert.match(r.headers.get("content-disposition"), new RegExp(`attachment; filename="${inv.number}\\.pdf"`));
      assert.equal(r.body.subarray(0, 5).toString(), "%PDF-");
      assert.ok(/FontFile/.test(r.body.toString("latin1")), "the Thai font is embedded");
      assert.equal((await fetchPdf(inv.id, login)).status, 200, "customers can download their own documents");
      assert.equal((await fetchPdf(inv.id, login2)).status, 404, "another customer cannot");
      assert.equal((await fetchPdf(inv.id, other)).status, 404, "another tenant cannot");
      assert.equal((await fetchPdf(inv.id, tech)).status, 403);
      assert.equal((await fetch(`${require("../../server/config").config().origin}/api/documents/${inv.id}/pdf`)).status, 401);
      assert.ok((await admin.query("SELECT 1 FROM audit_log WHERE action='document.downloaded' AND entity_id=$1", [inv.id])).rowCount >= 2);
      const lines = Array.from({ length: 90 }, (_, i) => ({ description: `รายการที่ ${i + 1} ซ่อมแซมระบบปรับอากาศขนาดใหญ่ พร้อมเปลี่ยนอะไหล่และทำความสะอาดคอยล์ร้อนคอยล์เย็นทั้งชุด`, qty: 1, unit_satang: 1000 + i }));
      const big = await ok("POST", "/api/quotations", { customer_id: customer.id, lines }, accountant);
      const pdf = await fetchPdf(big.id, accountant);
      const pages = (pdf.body.toString("latin1").match(/\/Type \/Page\b/g) || []).length;
      assert.ok(pages >= 4, `multi-page layout (${pages} pages)`);
      assert.equal((await ok("GET", `/api/documents/${inv.id}`, undefined, owner, 200)).credit_notes.length, 1);
      const cn = (await detail(inv.id)).credit_notes[0];
      assert.equal((await fetchPdf(cn.id, accountant)).status, 200, "credit notes render too");
    });

    await t.test("concurrent payments against an invoice with credits never over-collect", async () => {
      const inv = (await invoiceFor(await billableJob())).data;
      await credit(inv, [{ description: "ลดหนี้", qty: 1, unit_satang: 40000 }]);
      const pay = (n) => req("POST", "/api/payments", { invoice_id: inv.id, amount_satang: 30000, method: "BANK_TRANSFER", reference: "c" + n }, accountant);
      const results = await Promise.all([1, 2, 3, 4, 5, 6].map(pay));
      assert.equal(results.filter((r) => r.status === 201).length, 2, "60000 owed: exactly two payments of 30000 fit");
      const d = await detail(inv.id);
      assert.deepEqual([d.paid_satang, d.balance_satang], [60000, 0]);
    });
  } finally {
    await h.close();
    await admin.end();
  }
});
