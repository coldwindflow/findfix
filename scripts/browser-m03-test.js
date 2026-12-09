"use strict";
// FF-V5-02: public storefront sign-up-into-booking is paused by default (server/booking-policy.js); this journey tests that mechanism (kept for FF-V5-03).
process.env.FINDFIX_PUBLIC_INSTANT_BOOKING = "open";
// M03 browser E2E on a real PostgreSQL test database with synthetic data. One continuous commercial journey:
// platform plan -> tenant registration (UI) -> subscription -> branding and storefront -> storefront sign-up and booking (UI)
// -> dispatch to a branch technician -> completion, invoice, inventory consumption, profit -> analytics -> leave and branches
// -> notification settings and templates -> platform lifecycle (suspend/resume) -> responsive checks. Desktop and mobile.
const { chromium } = require("@playwright/test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const { Client } = require("pg");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { config } = require("../server/config");
const { deliverDue } = require("../server/notify");

const photo = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTioAAAAASUVORK5CYII=";
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const PASSWORD = "Synthetic-password-123";
// A real 64x64 PNG built in memory (no binary fixture checked in).
function pngLogo() {
  const crc = (buf) => { let c, crcv = 0xffffffff; for (const b of buf) { c = (crcv ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcv = (crcv >>> 8) ^ c; } return (crcv ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]); const out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4); return out; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(64, 0); ihdr.writeUInt32BE(64, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc(64 * (1 + 64 * 3));
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) { const o = y * (1 + 64 * 3) + 1 + x * 3; raw[o] = 200; raw[o + 1] = (x * 4) & 255; raw[o + 2] = (y * 4) & 255; }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
async function run() {
  process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
  const origin = config().origin;
  const dir = path.resolve(process.env.FF_EVIDENCE_DIR || "docs/evidence/m03");
  fs.mkdirSync(dir, { recursive: true });
  const failures = path.resolve(process.env.FF_FAILURE_DIR || ".local/browser-failures");
  fs.mkdirSync(failures, { recursive: true });
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const browser = await chromium.launch({ headless: true });
  const errors = [], pages = [];
  const must = async (m, p, b, s, st) => {
    const r = await h.request(m, p, b, s, { "Idempotency-Key": crypto.randomUUID() });
    assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const loginApi = async (slug, email) => {
    const r = await h.request("POST", "/api/login", { slug, email, password: PASSWORD });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    return { ...r.data, cookie: r.cookie, csrf: r.data.csrf_token };
  };
  const sessionPage = async (session, viewport = { width: 1280, height: 900 }, name = "page", url = "") => {
    const ctx = await browser.newContext({ viewport, locale: "th-TH", timezoneId: "Asia/Bangkok", acceptDownloads: true });
    if (session) await ctx.addCookies([{ name: "ff_session", value: session.cookie.split("=")[1], url: origin, httpOnly: true, sameSite: "Strict" }]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
    page.on("console", (m) => m.type() === "error" && !/status of (40[0-4]|409|429)/.test(m.text()) && errors.push(`${name}: ${m.text()}`));
    pages.push(page);
    await page.goto(origin + (url || (session ? "" : "/?login")));
    return page;
  };
  const nav = async (page, label) => {
    await require("./lib/nav").go(page, label);
    await page.locator("#main h1").first().waitFor();
  };
  const noOverflow = async (page, label) => {
    const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    assert.ok(o.sw <= o.cw + 1, `${label}: horizontal overflow ${o.sw} > ${o.cw}`);
  };
  const shot = (page, name) => page.screenshot({ path: path.join(dir, name), fullPage: true });
  const dialog = (page, name) => page.getByRole("dialog").filter({ has: page.getByRole("heading", { name }) });
  const until = async (fn, what) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error(`timed out waiting for ${what}`); };
  let step = "setup";
  try {
    // ---------------------------------------------------------------- 1. Platform: plan created in the console (UI)
    step = "platform plan";
    const root = await h.register("m03plat");
    await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [root.user_id]);
    const platform = await sessionPage(null, { width: 1280, height: 900 }, "platform", "/platform.html");
    await platform.getByLabel("อีเมล").fill(root.email);
    await platform.getByLabel("รหัสผ่าน").fill(PASSWORD);
    await platform.getByRole("button", { name: "เข้าสู่ระบบ", exact: true }).click();
    await platform.getByRole("button", { name: "แพ็กเกจ", exact: true }).click();
    await platform.getByRole("button", { name: "＋ สร้างแพ็กเกจ" }).click();
    const planForm = dialog(platform, "สร้างแพ็กเกจ");
    await planForm.getByLabel("รหัส (a-z 0-9 _ -)").fill("pro");
    await planForm.getByLabel("ชื่อ", { exact: true }).fill("แพ็กเกจโปร");
    await planForm.getByLabel("ราคา (สตางค์; ว่าง = ยังไม่กำหนด)").fill("99000");
    for (const f of ["multi_branch", "finance", "profitability", "warranty", "retention", "notification_settings", "inventory", "storefront", "branding", "analytics"]) await planForm.getByLabel(f, { exact: true }).check();
    await planForm.getByLabel("max_branches (ว่าง = ไม่จำกัด)").fill("3");
    await planForm.getByRole("button", { name: "บันทึก", exact: true }).click();
    await platform.getByText("บันทึกแพ็กเกจแล้ว").waitFor();
    await platform.getByRole("cell", { name: "pro", exact: true }).waitFor();
    await shot(platform, "platform-plans-desktop.png");

    // ---------------------------------------------------------------- 2. Tenant registers through the UI
    step = "tenant registration";
    let slug; // SYS-01 FF-002: the business code is generated by the server; read it back after registration
    const reg = await sessionPage(null, { width: 1280, height: 900 }, "register");
    await reg.getByRole("button", { name: "สร้างกิจการ", exact: true }).first().click();
    await reg.getByLabel("ชื่อผู้ใช้งาน").fill("เจ้าของร้านทดสอบ");
    await reg.getByLabel("ชื่อกิจการ").fill("ร้านแอร์ทดสอบ M03");
    await reg.getByLabel("อีเมล").fill("owner-m03@example.test");
    await reg.getByLabel("รหัสผ่าน (อย่างน้อย 12 ตัวอักษร)").fill(PASSWORD);
    await reg.locator("form").getByRole("button", { name: "สร้างกิจการ", exact: true }).click();
    await reg.getByRole("navigation").waitFor();
    const owner = await loginApi(null, "owner-m03@example.test");
    slug = (await h.request("GET", "/api/session", undefined, owner)).data.slug;
    assert.match(slug, /^[a-z0-9][a-z0-9-]{2,49}$/);
    assert.equal((await admin.query("SELECT count(*)::int n FROM subscriptions WHERE tenant_id=$1", [owner.tenant_id])).rows[0].n, 0, "a new tenant starts unmanaged: no invented trial or plan");

    step = "platform starts the subscription";
    await platform.getByRole("button", { name: "กิจการ", exact: true }).click();
    const row = platform.locator(`[data-tenant="${slug}"]`);
    await row.getByRole("button", { name: "เริ่มแพ็กเกจ" }).click();
    const start = dialog(platform, "เริ่มแพ็กเกจ");
    await start.getByLabel("แพ็กเกจ").selectOption("pro");
    await start.getByLabel("รูปแบบ").selectOption("grant");
    await start.getByLabel(/เหตุผล/).fill("synthetic authorized grant");
    await start.getByRole("button", { name: "บันทึก", exact: true }).click();
    await platform.getByText("เริ่มแพ็กเกจแล้ว").waitFor();
    assert.equal((await admin.query("SELECT status FROM subscriptions WHERE tenant_id=$1", [owner.tenant_id])).rows[0].status, "ACTIVE");
    await nav(reg, "แพ็กเกจและบิล");
    await reg.getByText("แพ็กเกจโปร").first().waitFor();
    await noOverflow(reg, "subscription page");
    await shot(reg, "tenant-subscription-desktop.png");
    await must("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);

    // ---------------------------------------------------------------- 3. Business setup (API) : two branches, two technicians
    step = "business setup";
    const svc = await must("POST", "/api/services", { name: "ล้างแอร์ผนัง", price_satang: 120000, first_min: 60, additional_min: 30 }, owner, 201);
    const b1 = await must("POST", "/api/branches", { name: "สาขาบางนา", address: "ที่อยู่สังเคราะห์ 1" }, owner, 201);
    const b2 = await must("POST", "/api/branches", { name: "สาขาลาดพร้าว", address: "ที่อยู่สังเคราะห์ 2" }, owner, 201);
    const techs = {};
    for (const [key, branch] of [["t1", b1], ["t2", b2]]) {
      const t = await h.invite(owner, "technician", `m03-${key}`);
      await must("POST", "/api/technicians", { user_id: t.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner, 201);
      techs[t.user_id] = t;
    }
    await must("PUT", `/api/warranty-policies/${svc.id}`, { period_days: 90, coverage: "รับประกันงานล้างแอร์" }, owner, 200);
    await must("PUT", `/api/recurrence-rules/${svc.id}`, { interval_days: 90, reminder_offsets: [7] }, owner, 200);
    await must("PUT", "/api/finance-settings", { legal_name: "ร้านแอร์ทดสอบ M03", address: "1 ถนนทดสอบ กรุงเทพฯ" }, owner, 200);

    // ---------------------------------------------------------------- 4. Branding and storefront (owner UI)
    step = "branding and storefront";
    const ownerPage = await sessionPage(owner, { width: 1280, height: 900 }, "owner");
    await nav(ownerPage, "หน้าร้านของฉัน");
    await ownerPage.getByRole("tab", { name: "แบรนด์และโลโก้", exact: true }).click();
    await ownerPage.getByLabel("ชื่อที่แสดง").fill("แอร์ดี บางนา");
    await ownerPage.getByLabel("โทรศัพท์").first().fill("021234567");
    await ownerPage.getByRole("button", { name: "บันทึกแบรนด์" }).click();
    await ownerPage.getByText("บันทึกแบรนด์แล้ว").waitFor();
    const logoPath = path.join(dir, "synthetic-logo.png");
    fs.writeFileSync(logoPath, pngLogo());
    await ownerPage.locator("[data-logo-input]").setInputFiles(logoPath);
    await ownerPage.getByRole("button", { name: "อัปโหลดโลโก้" }).click();
    await ownerPage.getByText("อัปโหลดโลโก้แล้ว").waitFor();
    await ownerPage.getByRole("tab", { name: "หน้าร้านออนไลน์" }).click();
    await ownerPage.getByLabel("เผยแพร่หน้าร้าน (ลูกค้าเปิดดูได้)").check();
    await ownerPage.getByLabel("ให้ลูกค้าสมัครสมาชิกและจองเอง").check();
    await ownerPage.getByLabel("แสดงราคาเริ่มต้นของบริการ").check();
    await ownerPage.getByLabel("หัวข้อหลัก").fill("ล้างแอร์ถึงบ้าน จองออนไลน์ได้ทันที");
    await ownerPage.getByRole("button", { name: "บันทึกหน้าร้าน" }).click();
    await ownerPage.getByText("บันทึกหน้าร้านแล้ว").waitFor();
    await noOverflow(ownerPage, "storefront settings");
    await shot(ownerPage, "owner-storefront-settings-desktop.png");
    // an uploaded file that is not an image is refused by the server
    fs.writeFileSync(path.join(dir, "not-image.png"), "MZ-not-an-image");
    await ownerPage.getByRole("tab", { name: "แบรนด์และโลโก้" }).click();
    await ownerPage.locator("[data-logo-input]").setInputFiles(path.join(dir, "not-image.png"));
    await ownerPage.getByRole("button", { name: "อัปโหลดโลโก้" }).click();
    await ownerPage.getByRole("alert").filter({ hasText: /./ }).first().waitFor();
    fs.rmSync(path.join(dir, "not-image.png"));

    step = "public storefront";
    const publicDesktop = await sessionPage(null, { width: 1280, height: 900 }, "store-desktop", `/s/${slug}`);
    await publicDesktop.getByRole("heading", { name: "ล้างแอร์ถึงบ้าน จองออนไลน์ได้ทันที" }).waitFor();
    const text = await publicDesktop.locator("main").innerText();
    assert.ok(text.includes("แอร์ดี บางนา") && text.includes("ล้างแอร์ผนัง"), "branding and catalog appear on the storefront");
    for (const forbidden of ["Cold Wind", "CWF", "coldwindflow", owner.tenant_id]) assert.ok(!text.includes(forbidden), `storefront must not show ${forbidden}`);
    assert.ok(await publicDesktop.locator("script[type='application/ld+json']").count() > 0, "structured data present");
    assert.equal((await fetch(`${origin}/s/${slug}/logo`)).status, 200);
    await shot(publicDesktop, "storefront-desktop.png");
    const publicMobile = await sessionPage(null, { width: 390, height: 844 }, "store-mobile", `/s/${slug}`);
    await publicMobile.getByRole("heading", { name: "ล้างแอร์ถึงบ้าน จองออนไลน์ได้ทันที" }).waitFor();
    await noOverflow(publicMobile, "storefront mobile");
    await shot(publicMobile, "storefront-mobile.png");

    // ---------------------------------------------------------------- 5. Customer joins from the storefront and books (UI)
    step = "storefront sign-up";
    const customerEmail = "cust-m03@example.test";
    await publicMobile.locator("#store-signup input[name=name]").fill("คุณลูกค้าหน้าร้าน");
    await publicMobile.locator("#store-signup input[name=email]").fill(customerEmail);
    await publicMobile.locator("#store-signup input[name=password]").fill(PASSWORD);
    await publicMobile.getByRole("button", { name: "สมัครและส่งคำขอจอง" }).click();
    await publicMobile.waitForURL((u) => new URL(u).searchParams.get("store") === slug);
    await publicMobile.getByRole("navigation").waitFor();
    const customer = await loginApi(slug, customerEmail);
    assert.equal((await must("GET", "/api/session", undefined, customer, 200)).role, "customer");
    await must("POST", "/api/customer-profile", { name: "คุณลูกค้าหน้าร้าน", phone: "0812345678" }, customer, 201);
    const site = await must("POST", "/api/sites", { name: "บ้านลูกค้า", address: "99/9 ที่อยู่ลับสังเคราะห์" }, customer, 201);
    await must("POST", "/api/assets", { site_id: site.id, name: "แอร์ห้องนอน", serial: "SYN-M03" }, customer, 201);

    step = "storefront booking";
    const customerPage = await sessionPage(customer, { width: 390, height: 844 }, "customer-mobile");
    await nav(customerPage, "จองบริการ");
    await customerPage.getByRole("button", { name: "ถัดไป: เลือกเวลา" }).click();
    await customerPage.getByLabel("วันที่ต้องการรับบริการ", { exact: true }).fill(day(2));
    await customerPage.getByRole("button", { name: "ค้นหาเวลาว่าง" }).click();
    await customerPage.getByRole("button", { name: "09:00", exact: true }).click();
    await customerPage.getByRole("button", { name: "ถัดไป: ตรวจสอบ" }).click();
    // FF-V5-03: the customer sends a request; the shop confirms it before the job is dispatched
    await customerPage.getByRole("button", { name: "ส่งคำขอจอง", exact: true }).click();
    await customerPage.getByRole("dialog").getByText("รอร้านยืนยัน", { exact: true }).first().waitFor();
    await shot(customerPage, "customer-booking-mobile.png");
    await customerPage.getByRole("button", { name: "ปิดหน้าต่าง" }).click();
    const request = (await must("GET", "/api/jobs", undefined, owner, 200)).find((j) => j.state === "REQUESTED");
    assert.ok(request, "the storefront booking is a request");
    await must("POST", `/api/jobs/${request.id}/request/accept`, {}, owner, 201);
    const job = (await must("GET", "/api/jobs", undefined, owner, 200)).find((j) => j.id === request.id && j.state === "CONFIRMED");
    assert.equal(job.source, "OWN", "storefront bookings are OWN");
    assert.equal(job.marketplace_fee_satang, 0, "no commission on an own storefront booking");
    const dispatched = (await admin.query("SELECT j.technician_id,j.branch_id,t.branch_id AS tech_branch FROM jobs j JOIN technicians t ON t.tenant_id=j.tenant_id AND t.id=j.technician_id WHERE j.id=$1", [job.id])).rows[0];
    assert.ok(dispatched.technician_id && dispatched.branch_id === dispatched.tech_branch, "dispatched through the shared scheduler to a technician whose branch the job carries");
    const tech = techs[dispatched.technician_id];
    assert.ok(tech, "assigned technician is one of this tenant's technicians");

    // ---------------------------------------------------------------- 6. Execution, invoice, warranty
    step = "execution";
    const doStep = (action, s) => must("POST", `/api/jobs/${job.id}/transition`, { action }, s, 201);
    await doStep("accept_assignment", tech);
    h.setTime(job.start_at);
    try {
      await doStep("travel", tech);
      await doStep("acknowledge_arrival", customer);
      await doStep("checkin", tech);
      await must("POST", `/api/jobs/${job.id}/evidence`, { note: "ล้างแอร์เสร็จ", checklist: { safety: true, service: true, cleanup: true }, photo_base64: photo }, tech, 201);
      await doStep("complete", tech);
    } finally {
      h.setTime(null);
    }
    {
      await nav(customerPage, "งานบริการ");
      await customerPage.getByRole("button", { name: "ดูงาน", exact: true }).first().click();
      await customerPage.getByRole("button", { name: "ยืนยันรับมอบงาน", exact: true }).click();
      await customerPage.getByRole("dialog").locator("form").getByRole("button", { name: "ยืนยันรับมอบงาน", exact: true }).click();
      await customerPage.getByRole("dialog").getByText("ลูกค้ายืนยันแล้ว", { exact: true }).waitFor();
      await customerPage.getByRole("button", { name: "ปิดหน้าต่าง" }).click();
    }
    assert.equal((await admin.query("SELECT state FROM jobs WHERE id=$1", [job.id])).rows[0].state, "ACCEPTED");
    const invoice = await must("POST", "/api/invoices", { job_id: job.id }, owner, 201);
    assert.equal(invoice.total_satang, 120000);
    assert.equal((await admin.query("SELECT count(*)::int n FROM warranties WHERE job_id=$1", [job.id])).rows[0].n, 1, "completion issued the warranty");
    const schedule = (await admin.query("SELECT status FROM service_schedules WHERE tenant_id=$1", [owner.tenant_id])).rows[0];
    assert.equal(schedule.status, "ACTIVE", "completion planned the next-service reminder");
    // PDF download through the real endpoint with the branded logo
    const pdfRes = await fetch(`${origin}/api/documents/${invoice.id}/pdf`, { headers: { Cookie: owner.cookie } });
    const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
    assert.equal([pdfRes.status, pdfBytes.subarray(0, 5).toString()].join(), "200,%PDF-");
    assert.ok((pdfBytes.toString("latin1").match(/\/Subtype \/Image/g) || []).length >= 1, "tenant logo is embedded in the PDF");
    fs.writeFileSync(path.join(dir, "invoice-branded.pdf"), pdfBytes);

    // ---------------------------------------------------------------- 7. Inventory consumption feeds expenses and profit (UI)
    step = "inventory";
    await nav(ownerPage, "คลังและจัดซื้อ");
    await ownerPage.getByRole("tab", { name: /สินค้าและคลัง/ }).click();
    await ownerPage.getByRole("button", { name: "＋ เพิ่มคลัง" }).click();
    await dialog(ownerPage, "เพิ่มคลัง/รถช่าง").getByLabel("ชื่อ").fill("คลังกลาง");
    await dialog(ownerPage, "เพิ่มคลัง/รถช่าง").getByRole("button", { name: "บันทึก", exact: true }).click();
    await ownerPage.getByText("เพิ่มแล้ว").first().waitFor();
    await ownerPage.getByRole("button", { name: "＋ เพิ่มสินค้า" }).click();
    const itemDialog = dialog(ownerPage, "เพิ่มสินค้า");
    await itemDialog.getByLabel("รหัสสินค้า (SKU)").fill("GAS-R32");
    await itemDialog.getByLabel("ชื่อ", { exact: true }).fill("น้ำยาแอร์ R32");
    await itemDialog.getByLabel("แจ้งเตือนเมื่อเหลือไม่เกิน").fill("3");
    await itemDialog.getByRole("button", { name: "บันทึก", exact: true }).click();
    await ownerPage.getByText("เพิ่มสินค้าแล้ว").waitFor();
    await ownerPage.getByRole("tab", { name: /^สต็อก/ }).click();
    await ownerPage.getByRole("button", { name: "＋ รับสินค้าเข้า" }).click();
    const receive = dialog(ownerPage, "รับสินค้าเข้าคลัง");
    await receive.getByLabel("จำนวน").fill("10");
    await receive.getByLabel("ราคารวมของที่รับ (บาท)").fill("50");
    await receive.getByRole("button", { name: "รับเข้า", exact: true }).click();
    await until(async () => (await admin.query("SELECT count(*)::int n FROM stock_movements WHERE tenant_id=$1", [owner.tenant_id])).rows[0].n === 1, "the receipt");
    await ownerPage.getByRole("button", { name: "เบิกเข้างาน", exact: true }).click();
    const issue = dialog(ownerPage, "เบิกวัสดุเข้างาน");
    await issue.getByLabel("จำนวน").fill("3");
    await issue.getByRole("button", { name: "เบิก", exact: true }).click();
    await until(async () => (await admin.query("SELECT count(*)::int n FROM stock_movements WHERE tenant_id=$1", [owner.tenant_id])).rows[0].n === 2, "the issue");
    // 10 units for 50 baht -> 3 units cost 15 baht = 1500 satang, on the job and in the profit figures
    const balance = (await admin.query("SELECT qty::text,value_satang::text FROM stock_balances WHERE tenant_id=$1", [owner.tenant_id])).rows[0];
    assert.deepEqual(balance, { qty: "7.000", value_satang: "3500" });
    const profit = await must("GET", `/api/finance/jobs/${job.id}/profit`, undefined, owner, 200);
    assert.deepEqual([profit.direct_costs.by_category.PART, profit.revenue.net_revenue_satang, profit.gross_profit_satang], [1500, 120000, 118500]);
    await ownerPage.getByText("7", { exact: true }).first().waitFor();
    await noOverflow(ownerPage, "inventory desktop");
    await shot(ownerPage, "owner-inventory-desktop.png");
    // the same movement cannot be applied twice by a double-click style retry
    const moves = await must("GET", "/api/inventory/movements", undefined, owner, 200);
    assert.deepEqual(moves.map((m) => m.kind).sort(), ["ISSUE", "RECEIPT"]);

    // ---------------------------------------------------------------- 8. Analytics (UI)
    step = "analytics";
    await nav(ownerPage, "รายงานและวิเคราะห์");
    await ownerPage.getByText("รายได้สุทธิ").first().waitFor();
    const analyticsText = await ownerPage.locator("#main").innerText();
    for (const expected of ["1,200.00", "1,185.00", "15.00"]) assert.ok(analyticsText.includes(expected), `analytics shows ${expected}`);
    assert.ok(analyticsText.includes("สาขาบางนา") || analyticsText.includes("สาขาลาดพร้าว"), "branch performance listed");
    await noOverflow(ownerPage, "analytics desktop");
    await shot(ownerPage, "owner-analytics-desktop.png");

    // ---------------------------------------------------------------- 9. Leave and branch operations
    step = "leave and branches";
    const techPage = await sessionPage(tech, { width: 390, height: 844 }, "technician-mobile");
    await nav(techPage, "การลา");
    await techPage.getByRole("button", { name: "＋ ขอลา" }).click();
    const leave = dialog(techPage, "ขอลา");
    await leave.getByLabel("ตั้งแต่วันที่", { exact: false }).fill(day(20)).catch(() => {});
    await leave.locator("input[name=start_date]").fill(day(20));
    await leave.locator("input[name=end_date]").fill(day(20));
    await leave.getByRole("button", { name: "ส่งคำขอ", exact: true }).click();
    await techPage.getByText("ส่งคำขอลาแล้ว").waitFor();
    await noOverflow(techPage, "technician leave");
    await nav(ownerPage, "สาขาและกำลังคน");
    await ownerPage.getByRole("tab", { name: /^กำลังคน/ }).click();
    await ownerPage.getByRole("button", { name: "อนุมัติ", exact: true }).first().click();
    await ownerPage.getByText("อนุมัติแล้ว วันดังกล่าวถูกปิดในตารางงาน").waitFor();
    assert.equal((await admin.query("SELECT status FROM leave_requests WHERE tenant_id=$1", [owner.tenant_id])).rows[0].status, "APPROVED");
    await ownerPage.getByText("กำลังคน 7 วันข้างหน้า").waitFor();
    await ownerPage.getByRole("tab", { name: /^สาขา/ }).click();
    const ownerBranches = await ownerPage.locator("#main").innerText();
    assert.ok(ownerBranches.includes("สาขาบางนา") && ownerBranches.includes("สาขาลาดพร้าว"), ownerBranches.slice(0, 600));
    await noOverflow(ownerPage, "branches desktop");
    await shot(ownerPage, "owner-branches-desktop.png");

    // ---------------------------------------------------------------- 10. Notification settings and templates (UI)
    step = "notification settings";
    await nav(ownerPage, "การแจ้งเตือน");
    const email = ownerPage.locator('[data-channel="EMAIL"]');
    await email.getByLabel("เปิดใช้ช่องทางนี้").check();
    await email.getByLabel(/โหมดทดสอบในเครื่อง/).check();
    await email.getByRole("button", { name: "บันทึก อีเมล" }).click();
    await ownerPage.getByText("บันทึกช่องทางแล้ว").waitFor();
    await ownerPage.locator('[data-channel="EMAIL"]').getByText(/โหมดทดสอบในเครื่อง \(จับข้อความไว้/).waitFor();
    assert.equal((await must("GET", "/api/notification-channels", undefined, owner, 200)).find((c) => c.channel === "EMAIL").state, "sandbox");
    await ownerPage.getByLabel("เหตุการณ์").selectOption({ label: "ยืนยันการจอง" });
    const custom = "สวัสดี {{customer_name}} ร้าน {{tenant_name}} ได้รับการจองของคุณแล้ว";
    await ownerPage.locator("textarea[name=body]").fill(custom);
    await ownerPage.getByRole("button", { name: "บันทึกข้อความ" }).click();
    await ownerPage.waitForFunction(async (c) => (await (await fetch("/api/notification-templates")).json()).some((t) => t.event_type === "booking.confirmation" && t.channel === "IN_APP" && t.body === c), custom);
    await ownerPage.locator("textarea[name=body]").fill("ข้อความที่ใช้ตัวแปรไม่รู้จัก {{secret}}");
    await ownerPage.getByRole("button", { name: "บันทึกข้อความ" }).click();
    await ownerPage.getByRole("alert").filter({ hasText: /./ }).first().waitFor();
    await ownerPage.getByRole("button", { name: "คืนค่าเริ่มต้น" }).click();
    await ownerPage.getByText(/คืนค่าเริ่มต้น/).first().waitFor();
    await noOverflow(ownerPage, "notification settings");
    await shot(ownerPage, "owner-notification-settings-desktop.png");
    assert.equal((await admin.query("SELECT count(*)::int n FROM notifications WHERE tenant_id=$1 AND status IN ('sent','delivered') AND channel<>'IN_APP' AND NOT EXISTS(SELECT 1 FROM notification_sandbox s WHERE s.notification_id=notifications.id)", [owner.tenant_id])).rows[0].n, 0, "nothing was sent externally: external channels are sandboxed or inactive");
    await deliverDue(h.db);

    // ---------------------------------------------------------------- 11. Repeat booking from the retention reminder
    step = "retention rebook";
    await nav(customerPage, "หลังการขาย");
    await customerPage.getByRole("button", { name: "เปิด", exact: true }).first().waitFor();
    await noOverflow(customerPage, "customer after-sales");
    await customerPage.getByRole("button", { name: "เปิด", exact: true }).first().click();
    await customerPage.getByText("อยู่ในประกัน").first().waitFor();
    await customerPage.getByRole("button", { name: "ปิดหน้าต่าง" }).first().click();
    await nav(customerPage, "จองบริการ");
    await customerPage.getByRole("button", { name: "ถัดไป: เลือกเวลา" }).click();
    await customerPage.getByLabel("วันที่ต้องการรับบริการ", { exact: true }).fill(day(5));
    await customerPage.getByRole("button", { name: "ค้นหาเวลาว่าง" }).click();
    await customerPage.getByRole("button", { name: "10:00", exact: true }).click();
    await customerPage.getByRole("button", { name: "ถัดไป: ตรวจสอบ" }).click();
    await customerPage.getByRole("button", { name: "ส่งคำขอจอง", exact: true }).click();
    await customerPage.getByRole("dialog").getByText("รอร้านยืนยัน", { exact: true }).first().waitFor();
    await customerPage.getByRole("button", { name: "ปิดหน้าต่าง" }).click();
    const repeat = (await admin.query("SELECT source,marketplace_fee_satang FROM jobs WHERE tenant_id=$1 AND id<>$2 ORDER BY created_at DESC LIMIT 1", [owner.tenant_id, job.id])).rows[0];
    assert.deepEqual([repeat.source, repeat.marketplace_fee_satang], ["OWN", 0], "the repeat visit stays an OWN booking with no commission");

    // ---------------------------------------------------------------- 12. Platform lifecycle: suspend, tenant is read-only, resume
    step = "platform lifecycle";
    await platform.reload();
    await platform.getByRole("button", { name: "กิจการ", exact: true }).click();
    const lifecycleRow = platform.locator(`[data-tenant="${slug}"]`);
    await lifecycleRow.getByRole("button", { name: "ระงับ", exact: true }).click();
    const suspend = dialog(platform, "ระงับ");
    await suspend.getByLabel("เหตุผล").fill("ทดสอบการระงับ");
    const [suspendResponse] = await Promise.all([
      platform.waitForResponse(r => new URL(r.url()).pathname === `/api/platform/tenants/${owner.tenant_id}/subscription` && r.request().method() === "POST" && r.request().postDataJSON()?.action === "suspend"),
      suspend.getByRole("button", { name: "บันทึก", exact: true }).click(),
    ]);
    assert.equal(suspendResponse.status(), 201);
    const blocked = await h.request("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, { "Idempotency-Key": crypto.randomUUID() });
    assert.equal(blocked.status, 402, JSON.stringify(blocked.data));
    assert.equal((await h.request("GET", "/api/jobs", undefined, owner)).status, 200, "a suspended tenant keeps read access to its own data");
    assert.equal((await h.request("GET", "/api/export", undefined, owner)).status, 200, "and can still export it");
    await nav(ownerPage, "แพ็กเกจและบิล").catch(() => {});
    await lifecycleRow.getByRole("button", { name: "เปิดใช้งาน", exact: true }).click();
    const resume = dialog(platform, "เปิดใช้งาน");
    await resume.getByLabel("เหตุผล").fill("ทดสอบเปิดใช้งานต่อ");
    const [resumeResponse] = await Promise.all([
      platform.waitForResponse(r => new URL(r.url()).pathname === `/api/platform/tenants/${owner.tenant_id}/subscription` && r.request().method() === "POST" && r.request().postDataJSON()?.action === "resume"),
      resume.getByRole("button", { name: "บันทึก", exact: true }).click(),
    ]);
    assert.equal(resumeResponse.status(), 201);
    await must("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    await platform.getByRole("button", { name: "ประวัติการดำเนินการ", exact: false }).click().catch(() => {});
    assert.ok((await admin.query("SELECT count(*)::int n FROM platform_audit")).rows[0].n >= 3, "every platform action is in the admin audit trail");
    await noOverflow(platform, "platform console");
    await shot(platform, "platform-tenants-desktop.png");
    // platform context never exposes customer data
    const dir2 = await h.request("GET", "/api/platform/tenants", undefined, { cookie: (await platform.context().cookies()).map((c) => `${c.name}=${c.value}`).join("; "), csrf: "x" });
    assert.ok(!JSON.stringify(dir2.data).includes("คุณลูกค้าหน้าร้าน"), "platform tenant directory carries no customer data");

    // ---------------------------------------------------------------- 13. Responsive pass on the staff pages (mobile)
    step = "responsive staff pages";
    const ownerMobile = await sessionPage(owner, { width: 390, height: 844 }, "owner-mobile");
    for (const label of ["แพ็กเกจและบิล", "หน้าร้านของฉัน", "สาขาและกำลังคน", "คลังและจัดซื้อ", "รายงานและวิเคราะห์", "การแจ้งเตือน"]) {
      await nav(ownerMobile, label);
      await noOverflow(ownerMobile, "owner mobile " + label);
    }
    await nav(ownerMobile, "รายงานและวิเคราะห์");
    await shot(ownerMobile, "owner-analytics-mobile.png");
    await nav(ownerMobile, "คลังและจัดซื้อ");
    await shot(ownerMobile, "owner-inventory-mobile.png");
    assert.equal((await h.request("GET", "/api/analytics", undefined, customer)).status, 403, "customers cannot read business analytics");
    assert.equal((await h.request("GET", "/api/inventory/items", undefined, customer)).status, 403);
    assert.deepEqual(errors, [], "no unexpected browser console or page errors");
    console.log("M03 browser journey PASS");
  } catch (e) {
    console.error(`M03 browser journey FAILED at step: ${step}`);
    if (errors.length) console.error("browser errors:", errors);
    for (const [i, p] of pages.entries()) await p.screenshot({ path: path.join(failures, `m03-failure-${i}.png`), fullPage: true }).catch(() => {});
    throw e;
  } finally {
    await browser.close();
    await h.close();
    await admin.end();
  }
}
withTestDatabase(run).catch((e) => {
  console.error(e.stack || e.message);
  process.exitCode = 1;
});
