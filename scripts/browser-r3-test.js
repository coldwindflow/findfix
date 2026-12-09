"use strict";
// UI-001-R3 browser journey (real PostgreSQL test database, SYNTHETIC data): internal workspaces redesigned on the shared kit.
// For each screen: real data is drawn, the main interactions work, the structural + WCAG contrast audit is clean, there is no horizontal overflow at phone/tablet/desktop widths,
// and a screenshot is stored under docs/evidence/ui-001/r3/<product>/. Automated checks only: no manual screen-reader or real-device testing.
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
const { go } = require("./lib/nav");

const WIDTHS = [320, 390, 768, 1024, 1440];
const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
async function run() {
  process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
  const origin = config().origin;
  const dir = path.resolve(process.env.FF_EVIDENCE_DIR || "docs/evidence/ui-001/r3");
  fs.mkdirSync(path.resolve(process.env.FF_FAILURE_DIR || ".local/browser-failures"), { recursive: true });
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const browser = await chromium.launch({ headless: true });
  const errors = [], audit = [], covered = [];
  const must = async (m, p, b, s, st) => { const r = await h.request(m, p, b, s, { "Idempotency-Key": crypto.randomUUID() }); assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(r.data)}`); return r.data; };
  const open = async (who, viewport, name) => {
    const ctx = await browser.newContext({ viewport, locale: "th-TH", timezoneId: "Asia/Bangkok" });
    const [n, v] = who.cookie.split("=");
    await ctx.addCookies([{ name: n, value: v, url: origin, httpOnly: true, sameSite: "Strict" }]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
    page.on("console", (m) => m.type() === "error" && !/status of (40[0-4]|409|410|429|500|503)|ERR_INTERNET_DISCONNECTED|Failed to load resource: net::/.test(m.text()) && errors.push(`${name}: ${m.text()}`));
    await page.goto(origin + "/?login");
    await page.locator(".app-shell").waitFor();
    return page;
  };
  const nav = async (page, label) => { await go(page, label); await page.locator("#main h1").first().waitFor(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(250); };
  const tab = async (page, name) => { await page.getByRole("tab", { name: new RegExp(name) }).click(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(250); };
  const shot = async (page, product, name) => {
    fs.mkdirSync(path.join(dir, product), { recursive: true });
    const vp = page.viewportSize();
    const height = await page.evaluate(() => Math.min(document.documentElement.scrollHeight, 2600));
    if (height > vp.height) await page.setViewportSize({ width: vp.width, height });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(dir, product, name) });
    await page.setViewportSize(vp);
  };
  const a11y = async (page, label) => { await page.waitForTimeout(400); const r = await auditPage(page); audit.push({ page: label, issues: r.out.length, contrast_checked: r.checked }); assert.deepEqual(r.out, [], `accessibility issues on ${label}`); };
  const widths = async (page, label) => {
    const vp = page.viewportSize();
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(120);
      const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      assert.ok(o.sw <= o.cw + 1, `${label}: horizontal overflow at ${width}px (${o.sw} > ${o.cw})`);
    }
    await page.setViewportSize(vp);
  };
  // One screen: open it, run the screen-specific assertions, audit, check widths, store a screenshot.
  const screen = async (page, { label, product, name, expect }) => {
    try { await nav(page, label); } catch (e) { console.error(`SCREEN ${product}/${name} failed:`, (await page.locator("body").innerText()).slice(0, 500)); throw e; }
    if (expect) await expect(page);
    await a11y(page, `${product}/${name}`);
    await widths(page, `${product}/${name}`);
    await shot(page, product, name + ".png");
    covered.push(`${product}/${name}`);
  };
  let step = "setup";
  try {
    step = "setup data";
    const owner = await h.register("r3o");
    await must("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await must("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner, 201);
    const svc2 = await must("POST", "/api/services", { name: "ซ่อมแอร์ น้ำหยด", price_satang: 90000, first_min: 60, additional_min: 30 }, owner, 201);
    const branch = await must("POST", "/api/branches", { name: "สาขาหลัก", address: "Synthetic" }, owner, 201);
    const techs = [];
    for (const suffix of ["r3t", "r3u"]) {
      const t = await h.invite(owner, "technician", suffix);
      await must("POST", "/api/technicians", { user_id: t.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id, svc2.id] }, owner, 201);
      techs.push(t);
    }
    // leave requests of the first technician: one waiting, one approved (the screen shows real rows)
    const leaveA = await must("POST", "/api/leave", { kind: "PERSONAL", start_date: new Date(Date.now() + 10 * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" }), end_date: new Date(Date.now() + 11 * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" }), reason: "ธุระครอบครัว" }, techs[0], 201);
    const leaveB = await must("POST", "/api/leave", { kind: "LEAVE", start_date: new Date(Date.now() + 20 * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" }), end_date: new Date(Date.now() + 22 * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" }), reason: "พักผ่อน" }, techs[0], 201);
    await must("POST", `/api/leave/${leaveB.id}/decision`, { decision: "APPROVED" }, owner, 201);
    void leaveA;
    const cust = await must("POST", "/api/customers", { name: "คุณสมศรี", phone: "0811111111", email: "c@example.test" }, owner, 201);
    const cust2 = await must("POST", "/api/customers", { name: "คุณสุรีย์", phone: "0822222222", email: "d@example.test" }, owner, 201);
    const site = await must("POST", "/api/sites", { name: "บ้านคุณสมศรี", address: "99 ถนนสมมติ กรุงเทพ", customer_id: cust.id }, owner, 201);
    const site2 = await must("POST", "/api/sites", { name: "คอนโดคุณสุรีย์", address: "10 ถนนสมมติ นนทบุรี", customer_id: cust2.id }, owner, 201);
    await must("POST", "/api/assets", { site_id: site.id, name: "แอร์ห้องนอน", serial: "SN-1" }, owner, 201);
    const target = day(1);
    for (const [minute, service, tech, s, c] of [[600, svc, 0, site, cust], [780, svc2, 1, site2, cust2], [900, svc, null, site, cust]]) {
      const items = [{ service_id: service.id, quantity: 1 }];
      const q = await must("POST", "/api/availability", { date: target, items }, owner, 201);
      await must("POST", "/api/jobs", { date: target, minute, site_id: s.id, customer_id: c.id, items, quote_fingerprint: q.quote_fingerprint, ...(tech === null ? {} : { technician_id: techs[tech].user_id }) }, owner, 201);
    }
    const customer = await h.invite(owner, "customer", "r3c");

    // ------------------------------------------------------------ Phase A: calendar and jobs
    step = "calendar";
    const b = await open(owner, { width: 1440, height: 900 }, "business");
    await screen(b, { label: "ปฏิทินงาน", product: "business", name: "calendar-day-today" });
    await b.getByLabel("ไปยังวันที่", { exact: true }).fill(target);
    await b.locator(".agenda .ag-item").first().waitFor();
    assert.equal(await b.locator(".agenda .ag-item").count(), 3, "three bookings on the chosen day come from the shared schedule");
    assert.ok(await b.locator(".board-block").count() >= 2, "resource board draws assigned jobs by real time and duration");
    const all = await must("GET", "/api/jobs", undefined, owner, 200);
    const unassigned = all.filter((j) => !j.technician_id && j.state !== "CANCELLED").length;
    assert.equal(await b.locator(".ag-tech.none").count(), unassigned, "unassigned jobs are flagged exactly as the schedule says");
    const techFilter = b.getByRole("group", { name: "กรองตามช่าง" });
    await techFilter.getByRole("button", { name: /^รอจัดช่าง/ }).click();
    if (unassigned) assert.equal(await b.locator(".agenda .ag-item").count(), unassigned, "filter shows only unassigned work");
    else await b.getByText("ไม่มีงานตามตัวกรอง", { exact: true }).waitFor();
    await techFilter.getByRole("button", { name: /^ทุกคน/ }).click();
    await b.getByRole("group", { name: "มุมมองปฏิทิน" }).getByRole("button", { name: "สัปดาห์" }).click();
    await b.locator(".week-grid").waitFor();
    assert.equal(await b.locator(".week-job").count(), 3, "week view lists the same jobs");
    await shot(b, "business", "calendar-week.png");
    await b.locator(".week-job").first().click();
    await b.getByRole("dialog").waitFor();
    await b.keyboard.press("Escape");
    await b.getByRole("group", { name: "มุมมองปฏิทิน" }).getByRole("button", { name: "วัน", exact: true }).click();
    await a11y(b, "business/calendar-after-filters");
    covered.push("business/calendar-week");

    step = "jobs list";
    await screen(b, { label: "งานบริการ", product: "business", name: "jobs", expect: async (p) => {
      await p.locator(".agenda .ag-item").first().waitFor();
      assert.equal(await p.locator(".agenda .ag-item").count(), 3);
      await p.getByRole("group", { name: "กรองงานตามสถานะ" }).getByRole("button", { name: /^ต้องดำเนินการ/ }).click();
      const need = (await must("GET", "/api/jobs", undefined, owner, 200)).filter((j) => ["SEARCHING", "ADMIN_FALLBACK"].includes(j.state) || !j.technician_id).length;
      assert.equal(await p.locator(".agenda .ag-item").count(), need, "needs-action filter matches the schedule");
      await p.getByLabel("ค้นหางาน").fill("ไม่มีงานนี้แน่นอน");
      await p.getByText("ไม่พบงานบริการ").waitFor();
      await p.getByLabel("ค้นหางาน").fill("");
      await p.getByRole("group", { name: "กรองงานตามสถานะ" }).getByRole("button", { name: /^ทั้งหมด/ }).click();
    } });

    // ------------------------------------------------------------ Phase B: CRM
    step = "crm";
    await screen(b, { label: "ลูกค้าและสถานที่", product: "business", name: "crm-customers", expect: async (p) => {
      await p.locator(".ld-row").first().waitFor();
      assert.equal(await p.locator(".ld-row").count(), 2);
      await p.getByLabel("ค้นหาชื่อ เบอร์โทร หรืออีเมล").fill("สุรีย์");
      assert.equal(await p.locator(".ld-row").count(), 1);
      await p.locator(".ld-row").first().click();
      await p.getByRole("heading", { name: "คุณสุรีย์", level: 2 }).waitFor();
      await tab(p, "สถานที่และอุปกรณ์");
      await p.getByText("10 ถนนสมมติ นนทบุรี").waitFor();
      await tab(p, "ประวัติงาน");
      await p.locator(".agenda .ag-item").first().waitFor();
      await tab(p, "เอกสาร");
      await p.getByText("ยังไม่มีเอกสาร").waitFor();
      await p.getByLabel("ค้นหาชื่อ เบอร์โทร หรืออีเมล").fill("");
    } });

    // ------------------------------------------------------------ Phase C: services and workforce
    step = "catalog and team";
    await screen(b, { label: "บริการและราคา", product: "business", name: "catalog", expect: async (p) => {
      assert.equal(await p.locator(".svc-card").count(), 2);
      await tab(p, "การจองและเวลา");
      await p.getByRole("button", { name: "ตั้งค่าเวลา" }).waitFor();
      await tab(p, "บริการและราคา");
    } });
    await screen(b, { label: "ทีมช่าง", product: "business", name: "team", expect: async (p) => {
      assert.equal(await p.locator(".tech-card").count(), 2);
      await tab(p, "สมาชิกและสิทธิ์");
      await p.locator(".mini-item").first().waitFor();
      await tab(p, "สาขา ทักษะ และการลา");
      await p.getByRole("button", { name: "เปิด" }).first().waitFor();
    } });
    await screen(b, { label: "สาขาและกำลังคน", product: "business", name: "branches" });
    await screen(b, { label: "ทักษะและทีมช่าง", product: "business", name: "workforce" });

    // ------------------------------------------------------------ Phase D/E/F: pay, inventory, growth, pro, network, subscription (tabbed module pages)
    step = "module workspaces";
    await screen(b, { label: "การเงินและเอกสาร", product: "pay", name: "finance", expect: async (p) => { await p.getByRole("tab", { name: "เอกสาร", exact: true }).waitFor(); await p.getByRole("group", { name: "กรองประเภทเอกสาร" }).waitFor(); } });
    await screen(b, { label: "คลังและจัดซื้อ", product: "pay", name: "inventory", expect: async (p) => { await p.getByRole("tab").first().waitFor(); } });
    await screen(b, { label: "การเติบโตและลูกค้าสัมพันธ์", product: "growth", name: "growth", expect: async (p) => { await p.getByRole("tab").first().waitFor(); } });
    await screen(b, { label: "สัญญาองค์กรและ SLA", product: "pro", name: "contracts" });
    await screen(b, { label: "รายงานและวิเคราะห์", product: "business", name: "analytics" });
    await screen(b, { label: "คุณภาพบริการและ SLA", product: "business", name: "quality" });
    await screen(b, { label: "หลังการขาย", product: "business", name: "after-sales" });
    await screen(b, { label: "แพ็กเกจและบิล", product: "business", name: "subscription" });
    await screen(b, { label: "เครือข่ายผู้ให้บริการ", product: "network", name: "network" });
    await screen(b, { label: "ตั้งค่ากิจการ", product: "business", name: "settings", expect: async (p) => { await p.getByRole("tab", { name: /ข้อมูลกิจการ/ }).waitFor(); await tab(p, "การรับจองและจัดคิว"); await tab(p, "ประวัติการเปลี่ยนแปลง"); await tab(p, "ข้อมูลกิจการ"); } });
    await screen(b, { label: "งานอัตโนมัติและแจ้งเตือนงานค้าง", product: "business", name: "automation" });

    // ------------------------------------------------------------ Phase G: Partner and customer internal screens
    step = "partner and customer";
    const t = await open(techs[0], { width: 390, height: 844 }, "partner");
    await screen(t, { label: "งานบริการ", product: "partner", name: "jobs", expect: async (p) => { await p.locator(".agenda .ag-item").first().waitFor(); assert.ok(await p.locator(".agenda .ag-item").count() >= 1, "the technician sees assigned work only"); } });
    await screen(t, { label: "ปฏิทิน", product: "partner", name: "calendar" });
    await screen(t, { label: "งานด่วนที่เสนอ", product: "partner", name: "offers", expect: async (p) => { await p.getByRole("button", { name: "บันทึกความพร้อม" }).waitFor(); await p.locator("summary", { hasText: "ตั้งวันทำงานของฉัน" }).waitFor(); } });
    await screen(t, { label: "การลา", product: "partner", name: "leave", expect: async (p) => { await p.getByRole("button", { name: "＋ ขอลา" }).waitFor(); await p.locator(".leave-card").first().waitFor(); assert.equal(await p.locator(".leave-card").count(), 2, "both requests are listed as cards"); const list = await p.locator(".leave-list").innerText(); assert.ok(list.includes("รออนุมัติ") && list.includes("อนุมัติแล้ว"), "pending and approved states are both shown"); } });
    await screen(t, { label: "การแจ้งเตือน", product: "partner", name: "notifications" });
    const c = await open(customer, { width: 390, height: 844 }, "customer");
    await screen(c, { label: "หน้าหลัก", product: "marketplace", name: "home", expect: async (p) => { await p.locator(".ffv2-banner--primary").waitFor(); assert.equal(await p.locator(".ff-visual-hero__content h1").count(), 1, "hero heading is live text inside the artwork composition"); assert.equal(await p.locator(".mk-service").count(), 2, "real services only"); } });
    await c.locator('nav.nav [data-nav="custaccount"]').first().click(); await c.locator('[data-link="provider"]').click();
    await c.locator(".pv-head").waitFor();
    await a11y(c, "marketplace/provider"); await widths(c, "marketplace/provider"); await shot(c, "marketplace", "provider.png"); covered.push("marketplace/provider");
    await screen(c, { label: "งานบริการ", product: "marketplace", name: "bookings" });
    await screen(c, { label: "หลังการขาย", product: "marketplace", name: "after-sales" });
    await screen(c, { label: "เอกสารของฉัน", product: "marketplace", name: "documents" });
    // ------------------------------------------------------------ Phase H (UI-FINAL): screens that had no journey coverage
    step = "remaining screens";
    for (const [label, product, name] of [["การเชื่อมต่อภายนอก", "business", "integrations"], ["หน้าร้านของฉัน", "business", "storefront"], ["เคลมและข้อร้องเรียน", "business", "claims"], ["การแจ้งเตือน", "business", "notifications"], ["คำขอจากองค์กร", "pro", "corporate"]])
      await screen(b, { label, product, name });
    await screen(t, { label: "ทักษะและทีมช่าง", product: "partner", name: "workforce-own" });
    await screen(t, { label: "คลังและจัดซื้อ", product: "partner", name: "inventory" });
    await screen(t, { label: "โปรไฟล์", product: "partner", name: "profile" });
    await screen(t, { label: "หน้าแรกช่าง", product: "partner", name: "home" });
    await screen(c, { label: "ข้อมูลและสถานที่", product: "marketplace", name: "locations" });
    await screen(c, { label: "เคลมและข้อร้องเรียน", product: "marketplace", name: "claims" });
    await screen(c, { label: "การแจ้งเตือน", product: "marketplace", name: "notifications" });
    for (const [file, product, name, wait] of [["join.html", "public", "join", "main, #app"], ["track.html", "public", "track", "main, #app"], ["portal.html", "public", "portal", "main, #app"], ["platform.html", "platform", "login", "main, #app, form"]]) {
      const pp = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "th-TH" });
      pp.on("pageerror", (e) => errors.push(file + ": " + e.message));
      await pp.goto(origin + "/" + file); await pp.locator(wait).first().waitFor(); await pp.waitForLoadState("networkidle");
      await a11y(pp, product + "/" + name); await widths(pp, product + "/" + name); await shot(pp, product, name + ".png"); covered.push(product + "/" + name); await pp.close();
    }
    // ------------------------------------------------------------ Phase H2 (UI-FINAL): the staff screens on a phone
    step = "business on a phone";
    const bm = await open(owner, { width: 390, height: 844 }, "business-mobile");
    for (const [label, name] of [["การเงินและเอกสาร", "finance"], ["คลังและจัดซื้อ", "inventory"], ["สาขาและกำลังคน", "branches"], ["เครือข่ายผู้ให้บริการ", "network"], ["การเติบโตและลูกค้าสัมพันธ์", "growth"], ["สัญญาองค์กรและ SLA", "contracts"], ["บริการและราคา", "catalog"], ["ตั้งค่ากิจการ", "settings"], ["ลูกค้าและสถานที่", "customers"], ["รายงานและวิเคราะห์", "analytics"]])
      await screen(bm, { label, product: "business-mobile", name });
    // ------------------------------------------------------------ Phase I (UI-FINAL): the platform console, signed in through its own login page (synthetic platform admin)
    step = "platform console";
    const pa = await h.register("r5p");
    await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [pa.user_id]);
    for (const scope of ["WAITLIST_ADMIN", "FOUNDING_ADMIN", "VERIFICATION_ADMIN", "MODERATION_ADMIN", "MONETIZATION_EDIT", "MONETIZATION_APPROVE", "MONETIZATION_ACTIVATE", "ADMIN_SCOPES"]) await admin.query("INSERT INTO platform_admin_scopes(user_id,scope) VALUES($1,$2)", [pa.user_id, scope]);
    const pp = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "th-TH", timezoneId: "Asia/Bangkok" });
    pp.on("pageerror", (e) => errors.push("platform: " + e.message));
    pp.on("console", (m) => m.type() === "error" && !/status of (40[0-4]|409|410|429|500|503)|Failed to load resource: net::/.test(m.text()) && errors.push("platform: " + m.text()));
    await pp.goto(origin + "/platform.html");
    await pp.getByLabel("อีเมล").fill(pa.email); await pp.getByLabel("รหัสผ่าน").fill("Synthetic-password-123");
    await pp.getByRole("button", { name: "เข้าสู่ระบบ" }).click();
    await pp.locator("nav[aria-label='เมนูแพลตฟอร์ม']").waitFor();
    const keys = await pp.locator("nav[aria-label='เมนูแพลตฟอร์ม'] button[data-tab]").evaluateAll((bs) => bs.map((b) => b.dataset.tab));
    assert.ok(keys.length >= 10, "the console exposes its sections: " + keys.length);
    await shot(pp, "platform", "console-home.png");
    for (const key of keys) {
      await pp.locator(`nav button[data-tab="${key}"]`).click();
      await pp.waitForLoadState("networkidle"); await pp.waitForTimeout(300);
      assert.equal(await pp.locator(".console-panel .error[role=alert]").count(), 0, `platform/${key}: the panel loads without an error state`);
      await a11y(pp, "platform/" + key); await shot(pp, "platform", key + ".png"); covered.push("platform/" + key);
    }
    await widths(pp, "platform console"); await pp.close();
    assert.deepEqual(errors, [], "no console or page errors");
    fs.mkdirSync(path.join(dir, "reports"), { recursive: true });
    fs.writeFileSync(path.join(dir, "reports", "r3-accessibility.json"), JSON.stringify({ generated_for: "FINDFIX-UI-001-R3", note: "automated structural + WCAG contrast audit on synthetic data; not a manual screen-reader review", screens: covered, audits: audit }, null, 2));
    console.log(`UI-001-R3 browser journey PASS (${covered.length} screens, ${audit.length} audits, ${WIDTHS.length} widths each)`);
  } catch (e) {
    console.error("UI-001-R3 browser journey FAILED at step:", step);
    console.error(e.stack || e);
    process.exitCode = 1;
  } finally {
    await browser.close();
    await admin.end();
    await h.close();
  }
}
withTestDatabase(run).catch((e) => { console.error(e); process.exitCode = 1; });
