"use strict";
// FINDFIX-SYS02-PRODUCT-EXPERIENCE-001: synthetic businesses built ONLY through the real APIs of a disposable test database
// (governed Free/Business/Team catalogue, platform grant for the paid plan). Used by the before/after screenshots and the browser test.
//   fresh    new business, nothing configured (Free)
//   partial  profile + one area + one service (Free)
//   freebiz  Free business with an invoice and a payment (shows what Free sees: revenue and cash, profit locked)
//   ops      Business plan, fully configured, jobs today, invoices, payments, job costs, employee and partner compensation,
//            a credit note and one loss-making job; owner + accountant + dispatcher accounts
const path = require("node:path");
const crypto = require("node:crypto");
const ROOT = path.resolve(__dirname, "../..");
const PW = "Synthetic-password-123";
const localDay = (n = 0) => new Date(Date.now() + n * 86400000 + 7 * 3600000).toISOString().slice(0, 10);
// The n-th future working day of the fixture technicians (Mon-Sat): a booking on a Sunday has no slot, which made these fixtures fail on
// Thursdays (Bangkok) when localDay(3) fell on a Sunday.
const workDay = (n) => { for (let d = 1, c = 0; ; d++) { const day = localDay(d); if (new Date(day + "T00:00:00Z").getUTCDay() !== 0 && ++c === n) return day; } };

async function buildFixtures({ admin, h }) {
  const { provision } = require(path.join(ROOT, "scripts/lib/commercial-catalogue"));
  const call = async (m, p, b, s, status) => {
    const r = await h.request(m, p, b, s, { "Idempotency-Key": crypto.randomUUID() });
    if ((status && r.status !== status) || (!status && r.status >= 300)) throw new Error(`${m} ${p} ${r.status} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  await admin.query("DELETE FROM auth_limits");
  const tag = [...crypto.randomBytes(6)].map((b) => "abcdefghijklmnopqrstuvwxyz"[b % 26]).join(""); // letters: never a digit run for the Beta guard
  // platform operators (synthetic) for the governed catalogue and the paid-plan grant
  const ops = [];
  for (const [i, scopes] of [[1, ["MONETIZATION_EDIT", "ADMIN_SCOPES"]], [2, ["MONETIZATION_APPROVE", "MONETIZATION_ACTIVATE"]]]) {
    const r = await call("POST", "/api/register", { email: `px-ops${i}-${tag}@example.test`, password: PW, name: `ops${i}`, tenant_name: `ops${i}` });
    await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [r.user_id]);
    for (const s of scopes) await admin.query("INSERT INTO platform_admin_scopes(user_id,scope) VALUES($1,$2)", [r.user_id, s]);
    const l = await h.request("POST", "/api/platform/login", { email: `px-ops${i}-${tag}@example.test`, password: PW });
    ops.push({ cookie: l.cookie, csrf: l.data.csrf_token });
  }
  await admin.query("INSERT INTO platform_settings(key,value) VALUES('policy_governance_active','true') ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value");
  // The commercial test phase shares one database: provision the governed catalogue only once.
  if (!(await admin.query("SELECT count(*)::int n FROM plans WHERE code IN ('free','business','team')")).rows[0].n) await provision(call, ops[0], ops[1]);
  for (const [k, v] of [["free_onboarding_plan_code", "free"], ["free_onboarding_restricted_uat", true]])
    await admin.query("INSERT INTO platform_settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [k, JSON.stringify(v)]);
  const register = async (key, shop) => {
    const email = `px-${key}-${tag}@example.test`;
    const r = await h.request("POST", "/api/register", { email, password: PW, name: "เจ้าของร้าน", tenant_name: shop }, undefined, { "Idempotency-Key": crypto.randomUUID() });
    if (r.status !== 201) throw new Error("register " + JSON.stringify(r.data));
    return { email, password: PW, tenant_id: r.data.tenant_id, cookie: r.cookie, csrf: r.data.csrf_token, shop };
  };
  const invite = async (owner, role, key, display) => {
    const email = `px-${key}-${tag}@example.test`;
    const inv = await call("POST", "/api/invitations", { email, role }, owner);
    const acc = await h.request("POST", "/api/invitations/accept", { token: new URL(inv.invitation_url).hash.slice(8), name: display || { technician: "ช่างสมชาย", accountant: "ฝ่ายบัญชี", dispatcher: "ผู้จัดงาน", admin: "ผู้ดูแล" }[role] || "สมาชิก", password: PW });
    if (acc.status !== 201) throw new Error("accept " + JSON.stringify(acc.data));
    return { email, password: PW, user_id: acc.data.user_id, cookie: acc.cookie, csrf: acc.data.csrf_token };
  };
  const profile = async (o, district, sub, phone) => {
    const p = await call("GET", "/api/business-profile", undefined, o);
    return call("PUT", "/api/business-profile", { version: p.version, name: p.name, timezone: "Asia/Bangkok", legal_name: "", branch_code: "00000", tax_id: "",
      address_line: "99 ถนนทดสอบ", province_code: district.slice(0, 2), district_code: district, subdistrict_code: sub, phone, email: "", public: { phone: true, email: false, address: false } }, o, 200);
  };
  const fresh = await register("fresh", "ร้านใหม่ยังไม่ตั้งค่า");
  const partial = await register("partial", "ร้านตั้งค่าบางส่วน");
  await profile(partial, "1033", "103301", "000-000-1001");
  await call("PUT", "/api/service-areas", { mode: "merge", areas: [{ area_code: "1033", active: true, expected_version: null }] }, partial, 200);
  await call("POST", "/api/services", { name: "ล้างแอร์", price_satang: 60000, first_min: 60, additional_min: 30 }, partial);

  // a configured business with real operations and money
  const setupShop = async (key, shop) => {
    const o = await register(key, shop);
    await profile(o, "1033", "103301", "000-000-2002");
    await call("PUT", "/api/service-areas", { mode: "merge", areas: ["1033", "1039", "1009"].map((area_code) => ({ area_code, active: true, expected_version: null })) }, o, 200);
    await call("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, o, 200);
    const svc = await call("POST", "/api/services", { name: "ล้างแอร์ติดผนัง", price_satang: 80000, first_min: 60, additional_min: 30 }, o);
    const tech = await invite(o, "technician", `${key}-tech`);
    await call("POST", "/api/technicians", { user_id: tech.user_id, visible: true, work_start: 480, work_end: 1080, work_days: [1, 2, 3, 4, 5, 6], max_jobs: 6, max_units: 12, service_ids: [svc.id], employment_type: "company" }, o);
    const customer = await call("POST", "/api/customers", { name: "คุณลูกค้าทดสอบ", phone: "000-000-3003" }, o);
    const site = await call("POST", "/api/sites", { name: "บ้าน", address: "ที่อยู่ทดสอบ", customer_id: customer.id, area_code: "1033" }, o);
    return { o, svc, tech, customer, site };
  };
  const job = async (s, o, date, technician, accepted = true) => {
    const items = [{ service_id: s.svc.id, quantity: 1 }];
    const quote = await call("POST", "/api/availability", { date, items }, o);
    const slot = quote.slots.find((x) => x.available) || quote.slots[0];
    const minute = slot ? Number(String(slot.start).split(":")[0]) * 60 + Number(String(slot.start).split(":")[1] || 0) : 600;
    const j = await call("POST", "/api/jobs", { date, minute, site_id: s.site.id, customer_id: s.customer.id, items, quote_fingerprint: quote.quote_fingerprint, ...(technician ? { technician_id: technician } : {}) }, o);
    if (accepted) await admin.query("UPDATE jobs SET state='ACCEPTED' WHERE id=$1", [j.id]);
    return j;
  };

  const free = await setupShop("freebiz", "ร้านฟรีมีรายได้");
  const fj = await job(free, free.o, workDay(1), free.tech.user_id);
  const finv = await call("POST", "/api/invoices", { job_id: fj.id }, free.o);
  await call("POST", "/api/payments", { invoice_id: finv.id, amount_satang: 50000, method: "CASH" }, free.o);

  const ops2 = await setupShop("ops", "ร้านแอร์มืออาชีพ");
  const o = ops2.o;
  await call("POST", `/api/platform/tenants/${o.tenant_id}/subscription`, { action: "change_plan", plan_code: "business", reason: "synthetic authorized grant (FINDFIX-SYS02-PRODUCT-EXPERIENCE-001 fixtures)" }, ops[1]);
  const accountant = await invite(o, "accountant", "ops-acc");
  const dispatcher = await invite(o, "dispatcher", "ops-disp");
  const partner = await invite(o, "technician", "ops-partner", "ช่างพันธมิตรวิชัย");
  await call("POST", "/api/technicians", { user_id: partner.user_id, visible: true, work_start: 480, work_end: 1080, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 6, max_units: 12, service_ids: [ops2.svc.id], employment_type: "partner" }, o);
  await call("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true, headline: "ล้างแอร์ ซ่อมแอร์ ถึงบ้าน", description: "ข้อมูลทดสอบ" }, o, 200);
  await call("PUT", `/api/storefront/services/${ops2.svc.id}`, { visible: true, description: "ล้างแอร์ติดผนังทั่วไป", sort_order: 1 }, o, 200);
  const j1 = await job(ops2, o, workDay(1), ops2.tech.user_id), j2 = await job(ops2, o, workDay(2), partner.user_id), j3 = await job(ops2, o, workDay(3), ops2.tech.user_id);
  const i1 = await call("POST", "/api/invoices", { job_id: j1.id }, accountant);
  const i2 = await call("POST", "/api/invoices", { job_id: j2.id }, accountant);
  const i3 = await call("POST", "/api/invoices", { job_id: j3.id }, accountant);
  await call("POST", "/api/payments", { invoice_id: i1.id, amount_satang: 80000, method: "BANK_TRANSFER" }, accountant);
  await call("POST", "/api/payments", { invoice_id: i2.id, amount_satang: 30000, method: "CASH" }, accountant);
  await call("POST", "/api/job-costs", { job_id: j1.id, category: "MATERIAL", description: "น้ำยาล้าง", amount_satang: 12000, incurred_on: localDay(0) }, accountant);
  await call("POST", "/api/job-costs", { job_id: j3.id, category: "PART", description: "อะไหล่ราคาแพง", amount_satang: 95000, incurred_on: localDay(0) }, accountant);
  await call("POST", "/api/compensation-records", { job_id: j1.id, technician_id: ops2.tech.user_id, payee_kind: "EMPLOYEE", basis: "PER_JOB", amount_satang: 20000, incurred_on: localDay(0), note: "ค่าแรงต่องาน" }, accountant);
  await call("POST", "/api/compensation-records", { job_id: j2.id, technician_id: partner.user_id, payee_kind: "PARTNER_PROVIDER", basis: "AGREED_AMOUNT", amount_satang: 35000, incurred_on: localDay(0), note: "ค่าตอบแทนพันธมิตร" }, accountant);
  await call("POST", "/api/credit-notes", { invoice_id: i2.id, reason: "ส่วนลดหลังงาน (ทดสอบ)", lines: [{ description: "ส่วนลดหลังงาน", qty: 1, unit_satang: 5000 }] }, accountant);
  // work for today: one unassigned job waiting for a technician
  // late in the day "today" may have no slot left: then tomorrow (the tests need one uninvoiced job, the day itself does not matter)
  await job(ops2, o, localDay(0), null, false).catch(() => job(ops2, o, workDay(1), null, false)).catch(() => null);
  // SYS02-PX-CLOSURE: a Business shop whose money days include a refund larger than that day's payments (negative cash day) and an invoiced
  // job with no recorded cost (cost data incomplete). Receipt dates are moved in the disposable database only (the API stamps "now").
  const negShop = await setupShop("neg", "ร้านมีคืนเงิน");
  await call("POST", `/api/platform/tenants/${negShop.o.tenant_id}/subscription`, { action: "change_plan", plan_code: "business", reason: "synthetic authorized grant (FINDFIX-SYS02-PX-CLOSURE fixtures)" }, ops[1]);
  const nj = await job(negShop, negShop.o, workDay(1), negShop.tech.user_id);
  const ninv = await call("POST", "/api/invoices", { job_id: nj.id }, negShop.o);
  const npay = await call("POST", "/api/payments", { invoice_id: ninv.id, amount_satang: 80000, method: "CASH" }, negShop.o);
  const nref = await call("POST", `/api/payments/${npay.payment.id}/refund`, { amount_satang: 30000, reason: "คืนเงินลูกค้า (ทดสอบ)" }, negShop.o);
  await admin.query("UPDATE payments SET received_at=now()-interval '2 days' WHERE id=$1", [npay.payment.id]);
  await admin.query("UPDATE payments SET received_at=now()-interval '1 day' WHERE id=$1", [nref.id]);
  // SYS02-PX-CLOSURE FIX 03: a fully set-up Free shop with no job yet (the dashboard keeps the guide and its booking line); the browser test
  // changes one thing at a time through the real APIs and reads what the guide claims.
  const rdShop = await setupShop("ready", "ร้านตรวจความพร้อม");
  await call("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true, headline: "ทดสอบความพร้อม", description: "ข้อมูลทดสอบ" }, rdShop.o, 200);
  await call("PUT", `/api/storefront/services/${rdShop.svc.id}`, { visible: true, description: "", sort_order: 0 }, rdShop.o, 200);
  // SYS02-PX-UAT-CLOSURE Fix C: a new shop with a service, a customer and a site but no technician yet (first job cannot find a queue)
  const notech = await register("notech", "ร้านยังไม่มีช่าง");
  await profile(notech, "1033", "103301", "000-000-5005");
  await call("PUT", "/api/service-areas", { mode: "merge", areas: [{ area_code: "1033", active: true, expected_version: null }] }, notech, 200);
  const ntSvc = await call("POST", "/api/services", { name: "ล้างแอร์", price_satang: 60000, first_min: 60, additional_min: 30 }, notech);
  const ntCustomer = await call("POST", "/api/customers", { name: "คุณลูกค้าแรก", phone: "000-000-6006" }, notech);
  await call("POST", "/api/sites", { name: "บ้าน", address: "ที่อยู่ทดสอบ", customer_id: ntCustomer.id, area_code: "1033" }, notech);
  // one account, two businesses: A stays Free, B gets the Business plan (business-switch checks); the session is in B
  const sw = await register("switch", "ร้านสลับ A");
  const b = await h.request("POST", "/api/session/businesses", { tenant_name: "ร้านสลับ B", password: PW }, sw, { "Idempotency-Key": crypto.randomUUID() });
  if (b.status >= 300) throw new Error("second business " + JSON.stringify(b.data));
  const bId = (await admin.query("SELECT t.id FROM tenants t JOIN memberships m ON m.tenant_id=t.id JOIN users u ON u.id=m.user_id WHERE u.email=$1 AND t.name='ร้านสลับ B'", [sw.email])).rows[0].id;
  await call("POST", `/api/platform/tenants/${bId}/subscription`, { action: "change_plan", plan_code: "business", reason: "synthetic authorized grant (FINDFIX-SYS02-PRODUCT-EXPERIENCE-001 fixtures)" }, ops[1]);
  const switcher = { email: sw.email, password: PW, cookie: b.cookie, csrf: b.data.csrf_token, freeName: "ร้านสลับ A", paidName: "ร้านสลับ B" };
  return { tag, password: PW, fresh, partial, freebiz: free.o, switcher, platform: ops[1], platformEditor: ops[0], notech: { ...notech, service: ntSvc }, ready: { ...rdShop.o, service: rdShop.svc, technician: rdShop.tech }, neg: { ...negShop.o, from: localDay(-6), to: localDay(0), paidOn: localDay(-2), refundOn: localDay(-1) }, ops: { ...o, accountant, dispatcher, technician: ops2.tech } };
}
module.exports = { buildFixtures, PW };
