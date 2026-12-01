"use strict";
// Review probes D: object-level authorization sweep, sessions/CSRF, concurrency, financial integrity, tracking tokens.
const test = require("node:test");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../integration/helpers");
const { png } = require("../../scripts/lib/mp-fixture");
const PW = "Synthetic-password-123";
const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
test("probe D", async () => {
  const h = await harness(); const out = []; const rec = (k, v) => out.push(`${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL }); await admin.connect();
  const R = (m, p, b, s, hdr = {}) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...hdr });
  const ok = async (m, p, b, s) => { const r = await R(m, p, b, s); if (r.status >= 300) throw new Error(`${m} ${p} ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
  const photo = png(40, 30, [100, 100, 200]).toString("base64");
  async function tenant(tag) {
    const owner = await h.register(tag);
    await ok("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner).catch(() => {});
    const svc = await ok("POST", "/api/services", { name: "บริการ", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const branch = await ok("POST", "/api/branches", { name: "B", address: "x" }, owner);
    const tech = await h.invite(owner, "technician", tag + "t"); const tech2 = await h.invite(owner, "technician", tag + "t2");
    for (const t of [tech, tech2]) await ok("POST", "/api/technicians", { user_id: t.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
    const acct = await h.invite(owner, "accountant", tag + "a"), disp = await h.invite(owner, "dispatcher", tag + "d");
    const cu1 = await h.invite(owner, "customer", tag + "c1"), cu2 = await h.invite(owner, "customer", tag + "c2");
    const c1 = await ok("POST", "/api/customers", { user_id: cu1.user_id, name: "C1" }, owner); await ok("POST", "/api/customers", { user_id: cu2.user_id, name: "C2" }, owner);
    const site = await ok("POST", "/api/sites", { name: "S", address: "x", customer_id: c1.id }, owner);
    const asset = await ok("POST", "/api/assets", { site_id: site.id, name: "A", serial: "S1" }, owner);
    await ok("PUT", `/api/warranty-policies/${svc.id}`, { period_days: 90, coverage: "x" }, owner);
    const items = [{ service_id: svc.id, quantity: 1 }];
    const mk = async (offset, techUser) => { const date = day(offset); const q = await ok("POST", "/api/availability", { date, items }, owner); return ok("POST", "/api/jobs", { date, minute: 600, site_id: site.id, customer_id: c1.id, items, quote_fingerprint: q.quote_fingerprint, technician_id: techUser.user_id }, owner); };
    const job = await mk(3, tech); const open = await mk(5, tech2);
    const step = (j, a, s) => ok("POST", `/api/jobs/${j.id}/transition`, { action: a }, s);
    await step(job, "accept_assignment", tech); h.setTime(job.start_at);
    try { await step(job, "travel", tech); await step(job, "acknowledge_arrival", cu1); await step(job, "checkin", tech); await ok("POST", `/api/jobs/${job.id}/evidence`, { note: "x", checklist: { safety: true, service: true, cleanup: true }, photo_base64: photo }, tech); await step(job, "complete", tech); await step(job, "approve", cu1); } finally { h.setTime(null); }
    const inv = await ok("POST", "/api/invoices", { job_id: job.id }, acct);
    const quote = await ok("POST", "/api/quotations", { customer_id: c1.id, lines: [{ description: "q", qty: 1, unit_satang: 10000 }] }, acct);
    const warr = (await ok("GET", "/api/warranties", undefined, owner))[0];
    const claim = await ok("POST", "/api/claims", { job_id: job.id, claim_type: "COMPLAINT", subject: "ไม่เย็น", description: "ใช้แล้วไม่เย็นเลย ตรวจสอบด้วย" }, cu1);
    const loc = await ok("POST", "/api/inventory/locations", { name: "W", kind: "WAREHOUSE" }, owner);
    const item = await ok("POST", "/api/inventory/items", { sku: "SK" + tag, name: "i", unit: "u" }, owner);
    return { owner, svc, branch, tech, tech2, acct, disp, cu1, cu2, c1, site, asset, job, open, inv, quote, warr, claim, loc, item, items };
  }
  try {
    await admin.query("DELETE FROM auth_limits");
    const A = await tenant("rda"), B = await tenant("rdb");
    // ---------------- D1 cross-tenant sweep: B's owner against A's objects
    const calls = [
      ["GET", `/api/jobs/${A.job.id}`], ["GET", `/api/jobs/${A.job.id}/ticket`], ["POST", `/api/jobs/${A.job.id}/tracking-link`, { action: "issue" }], ["POST", `/api/jobs/${A.open.id}/transition`, { action: "cancel", reason: "x" }],
      ["POST", `/api/jobs/${A.open.id}/assign`, { technician_id: B.tech.user_id }], ["POST", `/api/jobs/${A.open.id}/dispatch`, {}], ["GET", `/api/customers/${A.c1.id}/history`], ["PATCH", `/api/sites/${A.site.id}/zone`, { service_zone: "x", version: 1 }],
      ["GET", `/api/documents/${A.inv.id}`], ["POST", `/api/documents/${A.quote.id}/decision`, { decision: "APPROVED", note: "xxx" }], ["POST", `/api/documents/${A.inv.id}/void`, { reason: "xxx" }],
      ["POST", "/api/payments", { invoice_id: A.inv.id, amount_satang: 100, method: "CASH" }], ["POST", `/api/warranties/${A.warr.id}/requests`, { description: "x" }], ["POST", `/api/warranties/${A.warr.id}/adjust`, { action: "extend", days: 30, reason: "xx" }],
      ["POST", `/api/claims/${A.claim.id}/respond`, { body: "x", proposed_remedy: "REPAIR" }], ["POST", `/api/claims/${A.claim.id}/resolve`, { outcome: "UPHELD", responsible_party: "ORIGIN_BUSINESS", reasoning: "x", remedy: "REPAIR" }],
      ["GET", `/api/finance/jobs/${A.job.id}/profit`], ["GET", `/api/job-costs?job_id=${A.job.id}`], ["POST", "/api/job-costs", { job_id: A.job.id, category: "PART", description: "x", amount_satang: 100, incurred_on: day(0) }],
      ["POST", "/api/inventory/issue-to-job", { job_id: A.job.id, item_id: B.item.id, location_id: B.loc.id, qty: "1" }], ["POST", "/api/exchange/transfers", { job_id: A.job.id, kind: "TRANSFER", category_id: randomUUID(), region_code: "bkk" }],
      ["POST", "/api/invoices", { job_id: A.job.id }], ["GET", `/api/jobs/${A.job.id}/offers`],
    ];
    const leaks = [];
    for (const [m, p, b] of calls) { const r = await R(m, p, b, B.owner); if (r.status < 300) leaks.push(`${m} ${p} -> ${r.status} body=${JSON.stringify(r.data).slice(0, 300)}`); }
    rec("D1 tenant B owner vs tenant A objects: calls", calls.length); rec("D1 UNEXPECTED 2xx", leaks);
    // cross-object injection through creation endpoints
    const inj = [];
    const mkjob = (body) => R("POST", "/api/jobs", body, B.owner);
    const q = await ok("POST", "/api/availability", { date: day(7), items: B.items }, B.owner);
    for (const [label, over] of [["A's site", { site_id: A.site.id }], ["A's customer", { customer_id: A.c1.id }], ["A's technician", { technician_id: A.tech.user_id }], ["A's service", { items: A.items }]]) {
      const r = await mkjob({ date: day(7), minute: 600, site_id: B.site.id, customer_id: B.c1.id, items: B.items, quote_fingerprint: q.quote_fingerprint, technician_id: B.tech.user_id, ...over }); if (r.status < 300) inj.push(`${label} accepted ${r.status}`);
    }
    rec("D1 cross-tenant ids injected in booking (2xx = leak)", inj);
    rec("D1 quotation for A's customer by B", (await R("POST", "/api/quotations", { customer_id: A.c1.id, lines: [{ description: "x", qty: 1, unit_satang: 1 }] }, B.acct)).status);
    // ---------------- D1b same tenant, wrong role / wrong person
    const own = [];
    const t = async (label, r) => own.push(`${label}: ${r.status}`);
    await t("customer2 GET c1 job", await R("GET", `/api/jobs/${A.job.id}`, undefined, A.cu2)); await t("customer2 invoice doc", await R("GET", `/api/documents/${A.inv.id}`, undefined, A.cu2));
    await t("customer2 warranty request", await R("POST", `/api/warranties/${A.warr.id}/requests`, { description: "x" }, A.cu2)); await t("customer2 claim respond", await R("POST", `/api/claims/${A.claim.id}/respond`, { body: "x" }, A.cu2));
    await t("customer2 history of c1", await R("GET", `/api/customers/${A.c1.id}/history`, undefined, A.cu2)); await t("customer2 tracking link", await R("POST", `/api/jobs/${A.job.id}/tracking-link`, { action: "issue" }, A.cu2));
    await t("tech2 GET job of tech1", await R("GET", `/api/jobs/${A.job.id}`, undefined, A.tech2)); await t("tech2 transition job of tech1", await R("POST", `/api/jobs/${A.open.id}/transition`, { action: "accept_assignment" }, A.tech)); await t("tech2 evidence on tech1 job", await R("POST", `/api/jobs/${A.job.id}/evidence`, { note: "x" }, A.tech2));
    await t("technician pays invoice", await R("POST", "/api/payments", { invoice_id: A.inv.id, amount_satang: 1, method: "CASH" }, A.tech)); await t("dispatcher refunds", await R("POST", `/api/payments/${randomUUID()}/refund`, { amount_satang: 1, reason: "x" }, A.disp));
    await t("customer lists all customers", await R("GET", "/api/customers", undefined, A.cu1)); await t("customer GET /api/technicians", await R("GET", "/api/technicians", undefined, A.cu1)); await t("technician GET /api/finance/summary", await R("GET", `/api/finance/summary?from=${day(-30)}&to=${day(0)}`, undefined, A.tech));
    await t("customer imports", await R("POST", "/api/crm/import", { source_label: "x", rows: [{ name: "x" }] }, A.cu1)); await t("technician settings PUT", await R("PUT", "/api/finance-settings", { legal_name: "x" }, A.tech));
    rec("D1b same-tenant role/person checks (expect 4xx/404 all)", own);
    // ---------------- D2 sessions / CSRF
    const noCsrf = await h.request("POST", "/api/customers", { name: "x" }, { cookie: A.owner.cookie, csrf: "bad" }, { "Idempotency-Key": randomUUID() }); rec("D2 wrong CSRF token", noCsrf.status);
    const noCsrf2 = await h.request("POST", "/api/customers", { name: "x" }, { cookie: A.owner.cookie }, { "Idempotency-Key": randomUUID() }); rec("D2 missing CSRF token", noCsrf2.status);
    const bad = await h.request("POST", "/api/login", { email: "nobody@example.test", password: PW }); const wrong = await h.request("POST", "/api/login", { email: A.owner.email, password: "wrong-password-xyz" });
    rec("D2 login unknown e-mail vs wrong password", { unknown: `${bad.status} ${JSON.stringify(bad.data)}`, wrong: `${wrong.status} ${JSON.stringify(wrong.data)}` });
    const lg = await h.request("POST", "/api/login", { email: A.owner.email, password: PW }); const s2 = { cookie: lg.cookie, csrf: lg.data.csrf_token };
    rec("D2 new session works", (await R("GET", "/api/customers", undefined, s2)).status); await R("POST", "/api/logout", {}, s2).catch(() => {});
    rec("D2 cookie reuse after logout", (await R("GET", "/api/customers", undefined, s2)).status);
    const sc = (await fetch(`${process.env.APP_ORIGIN}/api/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: process.env.APP_ORIGIN }, body: JSON.stringify({ email: A.owner.email, password: PW }) })).headers.get("set-cookie"); rec("D2 Set-Cookie attributes", sc);
    let last; for (let i = 0; i < 40; i++) last = await h.request("POST", "/api/login", { email: A.owner.email, password: "wrong" + i }); rec("D2 login brute force after 40 attempts", last.status);
    await admin.query("DELETE FROM auth_limits");
    // ---------------- D3 concurrency
    const items = A.items, date = day(9);
    const qa = await ok("POST", "/api/availability", { date, items }, A.owner);
    const rs = await Promise.all(Array.from({ length: 8 }, () => h.request("POST", "/api/jobs", { date, minute: 660, site_id: A.site.id, customer_id: A.c1.id, items, quote_fingerprint: qa.quote_fingerprint, technician_id: A.tech.user_id }, A.owner, { "Idempotency-Key": randomUUID() })));
    rec("D3 8 parallel bookings, same technician and slot (statuses)", rs.map((r) => r.status).sort());
    // payments race
    const invTotal = A.inv.total_satang; const pay = async (amt) => h.request("POST", "/api/payments", { invoice_id: A.inv.id, amount_satang: amt, method: "CASH" }, A.acct, { "Idempotency-Key": randomUUID() });
    const ps = await Promise.all(Array.from({ length: 6 }, () => pay(invTotal)));
    rec("D3 6 parallel full payments on one invoice", { total: invTotal, statuses: ps.map((r) => r.status).sort(), paid: (await admin.query("SELECT COALESCE(sum(amount_satang),0)::int n FROM payments WHERE invoice_id=$1", [A.inv.id])).rows[0].n });
    const pid = ps.find((r) => r.status === 201)?.data.payment.id;
    const rf = await Promise.all(Array.from({ length: 6 }, () => h.request("POST", `/api/payments/${pid}/refund`, { amount_satang: invTotal, reason: "race" }, A.acct, { "Idempotency-Key": randomUUID() })));
    rec("D3 6 parallel full refunds of one payment", { statuses: rf.map((r) => r.status).sort(), refunded: (await admin.query("SELECT COALESCE(sum(amount_satang),0)::int n FROM payments WHERE reverses_id=$1 OR refund_of=$1", [pid]).catch(() => ({ rows: [{ n: "n/a" }] }))).rows[0].n });
    const k = randomUUID(); const i1 = await h.request("POST", "/api/payments", { invoice_id: A.inv.id, amount_satang: 1, method: "CASH" }, A.acct, { "Idempotency-Key": k }); const i2 = await h.request("POST", "/api/payments", { invoice_id: A.inv.id, amount_satang: 2, method: "CASH" }, A.acct, { "Idempotency-Key": k }); rec("D3 same key different body", `${i1.status}/${i2.status} ${i2.data?.error || ""}`);
    // ---------------- D5 financial input integrity
    const fin = [];
    const bad2 = [["amount 0", { amount_satang: 0 }], ["negative", { amount_satang: -100 }], ["fraction", { amount_satang: 1.5 }], ["string", { amount_satang: "100" }], ["huge", { amount_satang: 1e15 }], ["NaN-like", { amount_satang: null }], ["bad method", { amount_satang: 1, method: "BITCOIN" }]];
    for (const [l, o2] of bad2) { const r = await h.request("POST", "/api/payments", { invoice_id: A.inv.id, amount_satang: 1, method: "CASH", ...o2 }, A.acct, { "Idempotency-Key": randomUUID() }); fin.push(`${l}: ${r.status}`); }
    for (const [l, line] of [["qty 0", { qty: 0, unit_satang: 100 }], ["qty -1", { qty: -1, unit_satang: 100 }], ["unit negative", { qty: 1, unit_satang: -100 }], ["huge product", { qty: 100000, unit_satang: 2000000000 }], ["fraction qty", { qty: 1.5, unit_satang: 100 }]]) { const r = await R("POST", "/api/quotations", { customer_id: A.c1.id, lines: [{ description: "x", ...line }] }, A.acct); fin.push(`quotation ${l}: ${r.status} ${r.data?.error || ""} ${r.data?.total_satang ?? ""}`); }
    rec("D5 invalid money inputs", fin);
    // OWN commission
    const sum = await R("GET", `/api/finance/summary?from=${day(-30)}&to=${day(30)}`, undefined, A.owner); rec("D5 OWN job: marketplace commission in summary (satang)", sum.data?.totals?.marketplace_commission_satang);
    rec("D5 job source of A's job", (await admin.query("SELECT source FROM jobs WHERE id=$1", [A.job.id])).rows[0].source);
    // ---------------- D4 tracking
    const tl = await ok("POST", `/api/jobs/${A.job.id}/tracking-link`, { action: "issue" }, A.owner); const url = tl.tracking_url; const tok = new URLSearchParams(new URL(url).hash.slice(1)).get("t");
    const trk = (t2) => h.request("POST", "/api/public/tracking", { token: t2 }); const good = await trk(tok);
    rec("D4 valid token status/keys", { status: good.status, keys: Object.keys(good.data || {}), has_pii: /@|\d{9,}|ถนน|address|phone|email/i.test(JSON.stringify(good.data)) });
    const flip = tok.slice(0, -1) + (tok.endsWith("A") ? "B" : "A");
    rec("D4 tampered / truncated / empty / other-job token", { tampered: (await trk(flip)).status, truncated: (await trk(tok.slice(0, 20))).status, empty: (await trk("")).status, long: (await trk("A".repeat(5000))).status, object: (await h.request("POST", "/api/public/tracking", { token: { $ne: 1 } })).status });
    const tlB = await ok("POST", `/api/jobs/${B.job.id}/tracking-link`, { action: "issue" }, B.owner); rec("D4 token in query string path", (await h.request("GET", `/api/public/tracking?t=${tok}`)).status);
    await ok("POST", `/api/jobs/${A.job.id}/tracking-link`, { action: "revoke" }, A.owner); rec("D4 revoked token", (await trk(tok)).status);
    let st; for (let i = 0; i < 80; i++) st = (await trk("Z" + i + "x".repeat(40))).status; rec("D4 80 invalid token guesses -> last status", st); void tlB;
  } catch (e) { out.push("PROBE ERROR " + e.message.slice(0, 300)); } finally { console.log("PROBE-OUTPUT\n" + out.join("\n")); await admin.end(); await h.close(); }
});
