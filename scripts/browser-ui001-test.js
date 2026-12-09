"use strict";
// UI-001 browser journey on a real PostgreSQL test database with SYNTHETIC data: the v2 design system on the Business, Partner and customer apps, the storefront and the Platform console.
// Checks: real data on every new surface, workflow entry points still work (job dialog from the dispatch board and from the Partner home), no horizontal overflow at 320/360/390/430/768/1024/1440,
// structural + WCAG contrast audit, error/empty/offline states, keyboard focus, bottom sheets on mobile. Screenshots go to docs/evidence/ui-001/<product>/. Automated checks only: no manual
// screen-reader or real-device testing is performed here.
const { chromium } = require("@playwright/test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { config } = require("../server/config");
const { auditPage } = require("./lib/browser-audit");

const PASSWORD = "Synthetic-password-123";
const WIDTHS = [320, 360, 390, 430, 768, 1024, 1440];
const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
async function run() {
  process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
  const origin = config().origin;
  const dir = path.resolve(process.env.FF_EVIDENCE_DIR || "docs/evidence/ui-001");
  const failures = path.resolve(process.env.FF_FAILURE_DIR || ".local/browser-failures");
  fs.mkdirSync(failures, { recursive: true });
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const browser = await chromium.launch({ headless: true });
  const errors = [], pages = [], audit = [];
  const must = async (m, p, b, s, st) => { const r = await h.request(m, p, b, s, { "Idempotency-Key": crypto.randomUUID() }); assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(r.data)}`); return r.data; };
  const open = async (who, viewport, name, url = "/?login") => {
    const ctx = await browser.newContext({ viewport, locale: "th-TH", timezoneId: "Asia/Bangkok" });
    if (who?.cookie) { const [n, v] = who.cookie.split("="); await ctx.addCookies([{ name: n, value: v, url: origin, httpOnly: true, sameSite: "Strict" }]); }
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
    page.on("console", (m) => m.type() === "error" && !/status of (40[0-4]|409|410|429|500|503)|ERR_INTERNET_DISCONNECTED|Failed to load resource: net::/.test(m.text()) && errors.push(`${name}: ${m.text()}`));
    pages.push(page);
    await page.goto(origin + url);
    return page;
  };
  const nav = async (page, label) => { await require("./lib/nav").go(page, label); await page.locator("#main h1, #main h2").first().waitFor(); await page.waitForLoadState("networkidle"); };
  // Screenshots are taken after animations settle, with the viewport grown to the page height so fixed bars (bottom navigation) sit at the bottom like on a real device.
  const shot = async (page, product, name) => {
    fs.mkdirSync(path.join(dir, product), { recursive: true });
    await page.waitForTimeout(450);
    const vp = page.viewportSize();
    const height = await page.evaluate(() => Math.min(document.documentElement.scrollHeight, 2600));
    if (height > vp.height) await page.setViewportSize({ width: vp.width, height });
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(dir, product, name) });
    await page.setViewportSize(vp);
  };
  const a11y = async (page, label) => { await page.waitForTimeout(400); const r = await auditPage(page); audit.push({ page: label, issues: r.out.length, contrast_checked: r.checked }); assert.deepEqual(r.out, [], `${label}: accessibility issues`); };
  const widths = async (page, label) => {
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(120);
      const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      assert.ok(o.sw <= o.cw + 1, `${label}: horizontal overflow at ${width}px (${o.sw} > ${o.cw})`);
    }
  };
  let step = "setup";
  try {
    // ------------------------------------------------------------ synthetic tenant: a business, technicians, a customer and bookings
    step = "setup data";
    const owner = await h.register("ui1o");
    await must("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await must("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner, 201);
    const svc2 = await must("POST", "/api/services", { name: "ซ่อมแอร์ น้ำหยด", price_satang: 90000, first_min: 60, additional_min: 30 }, owner, 201);
    const branch = await must("POST", "/api/branches", { name: "สาขาหลัก", address: "Synthetic" }, owner, 201);
    const techs = [];
    for (const suffix of ["ui1t", "ui1u"]) {
      const t = await h.invite(owner, "technician", suffix);
      await must("POST", "/api/technicians", { user_id: t.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id, svc2.id] }, owner, 201);
      techs.push(t);
    }
    const cust = await must("POST", "/api/customers", { name: "คุณสมศรี", phone: "0811111111", email: "c@example.test" }, owner, 201);
    const site = await must("POST", "/api/sites", { name: "บ้านคุณสมศรี", address: "99 ถนนสมมติ กรุงเทพ", customer_id: cust.id }, owner, 201);
    let made = 0;
    for (const [d, minute, service, tech] of [[1, 600, svc, 0], [1, 780, svc2, 1], [2, 540, svc, 0]]) {
      const items = [{ service_id: service.id, quantity: 1 }];
      const q = await must("POST", "/api/availability", { date: day(d), items }, owner, 201);
      await must("POST", "/api/jobs", { date: day(d), minute, site_id: site.id, customer_id: cust.id, items, quote_fingerprint: q.quote_fingerprint, technician_id: techs[tech].user_id }, owner, 201);
      made++;
    }
    assert.equal(made, 3);
    const customer = await h.invite(owner, "customer", "ui1c");

    // ------------------------------------------------------------ Business: dashboard
    step = "business dashboard";
    const b = await open(owner, { width: 1440, height: 900 }, "business");
    await b.locator(".kpi-row").waitFor();
    assert.equal(await b.locator(".kpi").count(), 4, "four KPI tiles");
    assert.match(await b.locator(".kpi").first().innerText(), /งานวันนี้/);
    await b.getByRole("button", { name: /ทั้งหมด/ }).first().waitFor();
    await b.getByRole("button", { name: "วันถัดไป ›" }).click();
    const blocks = b.locator(".board-block");
    await blocks.first().waitFor();
    assert.equal(await blocks.count(), 2, "two bookings tomorrow are drawn from the real schedule");
    assert.ok(await b.locator(".board-name").getByText("Synthetic technician").count() >= 1, "lanes are named after real technicians");
    await blocks.first().click();
    await b.getByRole("dialog").getByText("นัดหมาย", { exact: true }).waitFor();
    await shot(b, "business", "dashboard-job-dialog-desktop.png");
    await b.keyboard.press("Escape");
    await b.getByRole("button", { name: "ปิดหน้าต่าง" }).click().catch(() => {});
    await b.locator(".board-block").first().waitFor();
    await b.getByRole("group", { name: "กรองงานวันนี้" }).getByRole("button", { name: /รอจัดช่าง/ }).click();
    assert.equal(await b.getByRole("group", { name: "กรองงานวันนี้" }).getByRole("button", { name: /รอจัดช่าง/ }).getAttribute("aria-pressed"), "true");
    await a11y(b, "business-dashboard");
    await shot(b, "business", "dashboard-desktop.png");
    await widths(b, "business dashboard");
    await b.setViewportSize({ width: 390, height: 844 });
    await shot(b, "business", "dashboard-mobile.png");
    await nav(b, "ปฏิทินงาน"); await a11y(b, "business-calendar"); await shot(b, "business", "calendar-mobile.png");
    await nav(b, "งานบริการ"); await a11y(b, "business-jobs"); await shot(b, "business", "jobs-mobile.png");

    // ------------------------------------------------------------ error and offline states are visible, never silent
    step = "error states";
    await b.setViewportSize({ width: 1440, height: 900 });
    await b.route("**/api/jobs", (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "INTERNAL" }) }));
    await nav(b, "ภาพรวม").catch(() => {});
    await b.getByRole("button", { name: "ลองอีกครั้ง" }).waitFor();
    await shot(b, "business", "error-state-desktop.png");
    await b.unroute("**/api/jobs");
    await b.getByRole("button", { name: "ลองอีกครั้ง" }).click();
    await b.locator(".kpi-row").waitFor();
    await b.context().setOffline(true);
    await nav(b, "งานบริการ").catch(() => {});
    await b.getByText("เชื่อมต่อไม่ได้", { exact: false }).first().waitFor();
    assert.equal(await b.locator("#toast").getByText("บันทึกแล้ว").count(), 0, "offline never reports success");
    await b.context().setOffline(false);

    // ------------------------------------------------------------ Partner (technician) app, mobile first
    step = "partner";
    const t = await open(techs[0], { width: 390, height: 844 }, "partner");
    await t.locator(".partner-top h1").getByText("สวัสดี").waitFor();
    const bottom = await t.getByRole("navigation", { name: "เมนูหลัก" }).locator(".nav-primary button").allInnerTexts();
    assert.equal(bottom.length, 4, "Partner bottom navigation has four items");
    for (const label of ["หน้าแรกช่าง", "งานบริการ", "ปฏิทิน", "โปรไฟล์"]) assert.ok(bottom.some((x) => x.includes(label)), `bottom navigation has ${label}`);
    await t.locator(".partner-featured").getByText(/ขั้นตอนถัดไป: ยืนยันรับงาน/).waitFor();
    await t.locator(".metric-strip .m").first().waitFor();
    assert.equal(await t.locator(".metric-strip .m").count(), 4);
    await t.getByRole("button", { name: /การแจ้งเตือน/ }).waitFor();
    await t.getByText("นำทางไปยังลูกค้า").first().waitFor();
    assert.equal(await t.getByText("ยังไม่แสดงข้อมูลค่าตอบแทนในแอปช่าง", { exact: false }).count(), 1, "wage visibility stays withheld");
    await a11y(t, "partner-home");
    await shot(t, "partner", "home-mobile.png");
    await widths(t, "partner home");
    await t.setViewportSize({ width: 390, height: 844 });
    await t.locator(".partner-featured").getByRole("button", { name: "เปิดงาน", exact: true }).click();
    const sheet = t.getByRole("dialog");
    await sheet.getByText("นัดหมาย", { exact: true }).waitFor();
    const box = await sheet.boundingBox();
    assert.ok(box.width >= 388 && box.y + box.height >= 840, "on mobile the job dialog is a bottom sheet");
    await shot(t, "partner", "job-sheet-mobile.png");
    await sheet.getByRole("button", { name: "ปิดหน้าต่าง" }).click();
    await nav(t, "ปฏิทิน"); await a11y(t, "partner-calendar"); await shot(t, "partner", "calendar-mobile.png"); await widths(t, "partner calendar");
    await t.setViewportSize({ width: 390, height: 844 });
    await nav(t, "โปรไฟล์"); await a11y(t, "partner-profile"); await shot(t, "partner", "profile-mobile.png");
    await t.getByRole("button", { name: "งานด่วนที่เสนอ", exact: true }).click();
    await t.locator("#main h1, #main h2").first().waitFor();
    await a11y(t, "partner-offers"); await shot(t, "partner", "offers-mobile.png");
    const td = await open(techs[1], { width: 1440, height: 900 }, "partner-desktop");
    await td.locator(".partner-top").waitFor(); await shot(td, "partner", "home-desktop.png");

    // ------------------------------------------------------------ customer app (Marketplace role): home, booking
    step = "customer";
    const c = await open(customer, { width: 390, height: 844 }, "customer");
    await c.locator(".ffv2-banner--primary .ffv2-banner__title").waitFor(); // FF-V2-B12 Customer Home
    await c.getByRole("button", { name: "เพิ่มข้อมูลและสถานที่" }).first().waitFor();
    assert.equal(await c.locator(".ffv2-card").count(), 2, "only real, active services are listed");
    assert.match(await c.locator(".ffv2-card").first().innerText(), /เริ่มต้น ฿/);
    await c.locator('nav.nav [data-nav="custsearch"]').first().click(); await c.getByLabel("ค้นหาบริการ หรือบอกปัญหาของคุณ").fill("ไม่มีบริการนี้"); await c.getByText("ไม่พบบริการที่ตรงกับการค้นหา").waitFor(); await c.locator('nav.nav [data-nav="custhome"]').first().click(); await c.locator(".ffv2-card").first().waitFor();
    await c.locator('nav.nav [data-nav="custaccount"]').first().click(); await c.locator('[data-link="provider"]').click(); await c.locator(".pv-head").waitFor(); assert.equal(await c.locator(".pv-row").count(), 2, "provider profile lists the same real services"); await c.getByRole("button", { name: "กลับหน้าหลัก" }).click(); await c.locator(".ffv2-banner--primary").waitFor();
    await a11y(c, "customer-home-new"); await shot(c, "marketplace", "home-new-customer-mobile.png");
    await must("POST", "/api/customer-profile", { name: "คุณสมศรี ใจดี", phone: "0899999999" }, customer, 201);
    await must("POST", "/api/sites", { name: "คอนโด สุขุมวิท 101", address: "88 สุขุมวิท 101 กรุงเทพฯ" }, customer, 201);
    await c.reload();
    await c.getByRole("button", { name: /^จองบริการ/ }).first().waitFor();
    await a11y(c, "customer-home"); await shot(c, "marketplace", "home-mobile.png"); await widths(c, "customer home");
    await c.setViewportSize({ width: 390, height: 844 });
    await c.getByRole("button", { name: /^จองบริการ/ }).first().click(); // FF-V2-B12: booking starts from the Home call to action (four approved tabs)
    await c.getByText("1. บริการและสถานที่").waitFor();
    await a11y(c, "customer-booking"); await shot(c, "marketplace", "booking-step1-mobile.png"); await widths(c, "customer booking");
    await c.setViewportSize({ width: 390, height: 844 });
    await c.getByRole("button", { name: /ถัดไป/ }).click();
    await c.getByRole("button", { name: "ค้นหาเวลาว่าง" }).click();
    await c.locator(".slot").first().waitFor({ timeout: 15000 });
    await shot(c, "marketplace", "booking-step2-mobile.png");
    await nav(c, "การจอง"); await shot(c, "marketplace", "my-bookings-mobile.png");

    // ------------------------------------------------------------ storefront (server rendered) and Platform console
    step = "storefront and platform";
    await must("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true, headline: "ล้าง ซ่อม ติดตั้งแอร์", description: "ร้านทดสอบ (ข้อมูลสังเคราะห์)", meta_title: "ร้านทดสอบ", meta_description: "สาธิต" }, owner, 200);
    const s = await open(null, { width: 1440, height: 900 }, "storefront", `/s/${owner.slug}`);
    await s.locator(".store-services li").first().waitFor();
    await a11y(s, "storefront"); await shot(s, "storefront", "storefront-desktop.png"); await widths(s, "storefront");
    await s.setViewportSize({ width: 390, height: 844 }); await shot(s, "storefront", "storefront-mobile.png");
    const pa = await h.register("ui1p");
    await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [pa.user_id]);
    await admin.query("INSERT INTO platform_admin_scopes(user_id,scope) SELECT $1,x FROM unnest($2::text[]) x", [pa.user_id, ["WAITLIST_ADMIN", "MODERATION_ADMIN"]]);
    const p = await open(null, { width: 1440, height: 900 }, "platform", "/platform.html");
    await p.getByLabel("อีเมล").fill(pa.email); await p.getByLabel("รหัสผ่าน").fill(PASSWORD);
    await p.getByRole("button", { name: "เข้าสู่ระบบ", exact: true }).click();
    await p.locator("[data-tab]").first().waitFor();
    assert.equal(await p.locator(".console-group").count(), 6, "console navigation has six labelled sections");
    await a11y(p, "platform-console"); await shot(p, "platform", "console-desktop.png"); await widths(p, "platform console");
    await p.setViewportSize({ width: 390, height: 844 });
    await p.locator("[data-tab]").filter({ hasText: "Founding Technician" }).first().click();
    await shot(p, "platform", "console-mobile.png");

    // ------------------------------------------------------------ authentication page
    step = "auth";
    const a = await open(null, { width: 1440, height: 900 }, "auth");
    await a.locator(".au-card").waitFor(); await a11y(a, "auth-login"); await shot(a, "auth", "login-desktop.png"); await widths(a, "auth");
    await a.setViewportSize({ width: 390, height: 844 }); await shot(a, "auth", "login-mobile.png");

    // ------------------------------------------------------------ nothing outside the intended scope changed
    assert.equal((await admin.query("SELECT value FROM platform_settings WHERE key='real_billing_enabled'")).rows[0].value, false);
    fs.mkdirSync(path.join(dir, "reports"), { recursive: true });
    fs.writeFileSync(path.join(dir, "reports", "ui001-accessibility.json"), JSON.stringify({ note: "Automated: structural checks + WCAG 2 text contrast from rendered styles + overflow at 320/360/390/430/768/1024/1440. Manual screen-reader and real-device testing NOT performed.", widths: WIDTHS, pages: audit }, null, 2));
    assert.deepEqual(errors, [], "no unexpected browser console or page errors");
    console.log(`UI-001 browser journey PASS (${audit.length} audits incl. contrast, 0 issues; 7 widths)`);
  } catch (e) {
    console.error(`UI-001 browser journey FAILED at step: ${step}`);
    if (errors.length) console.error("browser errors:", errors);
    for (const [i, pg] of pages.entries()) await pg.screenshot({ path: path.join(failures, `ui001-failure-${i}.png`), fullPage: true }).catch(() => {});
    throw e;
  } finally {
    await browser.close();
    await h.close();
    await admin.end();
  }
}
withTestDatabase(run).catch((e) => { console.error(e.stack || e.message); process.exitCode = 1; });
