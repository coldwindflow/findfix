"use strict";
// M04 browser E2E on a real PostgreSQL test database with synthetic data. Journeys through the real UI (desktop) with responsive checks (mobile):
// corporate contract and SLA; skills and certification; provider onboarding with platform approval; marketplace request -> quotation -> award -> scheduling ->
// completion -> claim -> authorized resolution; privacy consent, withdrawal and export. The network is switched on only in this isolated test database.
const { chromium } = require("@playwright/test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { config } = require("../server/config");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const PASSWORD = "Synthetic-password-123";
async function run() {
  process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
  const origin = config().origin;
  const dir = path.resolve(process.env.FF_EVIDENCE_DIR || "docs/evidence/m04");
  fs.mkdirSync(dir, { recursive: true });
  const failures = path.resolve(process.env.FF_FAILURE_DIR || ".local/browser-failures");
  fs.mkdirSync(failures, { recursive: true });
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const browser = await chromium.launch({ headless: true });
  const errors = [], pages = [];
  const must = async (m, p, b, s, st, extra = {}) => {
    const r = await h.request(m, p, b, s, { "Idempotency-Key": crypto.randomUUID(), ...extra });
    assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const loginApi = async (slug, email) => {
    const r = await h.request("POST", "/api/login", { slug, email, password: PASSWORD });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    return { ...r.data, cookie: r.cookie, csrf: r.data.csrf_token };
  };
  const open = async (cookies, viewport, name, url = "/?login") => {
    const ctx = await browser.newContext({ viewport, locale: "th-TH", timezoneId: "Asia/Bangkok", acceptDownloads: true });
    if (cookies.length) await ctx.addCookies(cookies.map(([n, v]) => ({ name: n, value: v, url: origin, httpOnly: true, sameSite: "Strict" })));
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
    page.on("console", (m) => m.type() === "error" && !/status of (40[0-4]|409|410|429)/.test(m.text()) && errors.push(`${name}: ${m.text()}`));
    pages.push(page);
    await page.goto(origin + url);
    return page;
  };
  const tenantPage = (session, viewport = { width: 1280, height: 900 }, name = "tenant") => open([["ff_session", session.cookie.split("=")[1]]], viewport, name);
  const nav = async (page, label) => { await require("./lib/nav").go(page, label); await page.locator("#main h1").first().waitFor(); };
  const dlg = (page, name) => page.getByRole("dialog").filter({ has: page.getByRole("heading", { name }) });
  const toastText = (page, text) => page.locator("#toast").getByText(text).first().waitFor();
  const noOverflow = async (page, label) => {
    const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    assert.ok(o.sw <= o.cw + 1, `${label}: horizontal overflow ${o.sw} > ${o.cw}`);
  };
  const shot = (page, name) => page.screenshot({ path: path.join(dir, name), fullPage: true });
  const until = async (fn, what) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error(`timed out waiting for ${what}`); };
  const tab = async (page, label) => { await page.locator("[data-tab]").filter({ hasText: label }).first().click(); await page.waitForTimeout(150); };
  let step = "setup";
  try {
    await admin.query("DELETE FROM auth_limits");
    await admin.query("UPDATE platform_settings SET value='true' WHERE key IN ('network_active','synthetic_verification_allowed')"); // isolated synthetic test configuration only
    const mkTenant = async (suffix) => {
      const owner = await h.register(suffix);
      await must("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
      const svc = await must("POST", "/api/services", { name: "ล้างแอร์ " + suffix, price_satang: 50000, first_min: 60, additional_min: 30 }, owner, 201);
      const branch = await must("POST", "/api/branches", { name: "สาขา", address: "Synthetic" }, owner, 201);
      const tech = await h.invite(owner, "technician", suffix + "t");
      await must("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner, 201);
      return { owner, svc, tech };
    };
    const A = await mkTenant("m04a"), B = await mkTenant("m04b");
    await admin.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'MARKETPLACE',true,'synthetic test configuration')", [B.owner.tenant_id]);
    const root = await h.register("m04plat");
    await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [root.user_id]);

    // ---------------------------------------------------------------- 1. Corporate contract and SLA (tenant A, UI)
    step = "corporate contract";
    const a = await tenantPage(A.owner, { width: 1280, height: 900 }, "owner-a");
    await nav(a, "สัญญาองค์กรและ SLA");
    await a.getByRole("button", { name: "เพิ่มลูกค้าองค์กร" }).click();
    let d = dlg(a, "เพิ่มลูกค้าองค์กร");
    await d.getByLabel("ชื่อบริษัท").fill("บริษัท ตัวอย่าง เอ็มโฟร์ จำกัด");
    await d.getByLabel("เลขประจำตัวผู้เสียภาษี 13 หลัก").fill("0105536000003");
    await d.getByRole("button", { name: "บันทึก", exact: true }).click();
    await toastText(a, "บันทึกแล้ว");
    await a.getByRole("button", { name: "สร้างแม่แบบ" }).click();
    d = dlg(a, "สร้างแม่แบบสัญญา");
    await d.getByLabel("ชื่อแม่แบบ").fill("แม่แบบทดสอบ (ไม่ใช่ข้อกำหนดทางกฎหมาย)");
    await d.getByLabel("ข้อความ (เขียนโดยกิจการ)").fill("ข้อความทดสอบที่กิจการเขียนเอง");
    await d.getByRole("button", { name: "บันทึก", exact: true }).click();
    await toastText(a, "บันทึกแล้ว");
    await a.getByRole("button", { name: "อนุมัติ", exact: true }).click();
    await toastText(a, "อนุมัติแม่แบบแล้ว");
    await a.getByRole("tab", { name: /SLA และการผิด SLA/ }).click();
    await a.getByRole("button", { name: "สร้างนโยบาย SLA" }).click();
    d = dlg(a, "สร้างนโยบาย SLA");
    await d.getByLabel("ชื่อ", { exact: true }).fill("SLA ทดสอบ");
    await d.getByLabel("ตอบรับภายใน (นาที)").fill("30");
    await d.getByLabel("งานเสร็จภายใน (นาที)").fill("120");
    await d.getByLabel("ยกระดับระดับ 1 หลังเกินกำหนด (นาที)").fill("15");
    await d.getByRole("button", { name: "บันทึก", exact: true }).click();
    await toastText(a, "บันทึกแล้ว");
    await a.getByRole("tab", { name: /สัญญาและลูกค้าองค์กร/ }).click();
    await a.getByRole("button", { name: "สร้างสัญญา", exact: true }).click();
    d = dlg(a, "สร้างสัญญาบริการ");
    await d.getByLabel("ชื่อสัญญา").fill("สัญญาบำรุงรักษาทดสอบ");
    await d.getByLabel("เริ่ม").fill(day(-1));
    await d.getByLabel("สิ้นสุด").fill(day(300));
    await d.getByLabel("แม่แบบ (อนุมัติแล้ว)").selectOption({ index: 1 });
    await d.getByLabel("นโยบาย SLA").selectOption({ index: 1 });
    await d.getByLabel("การเรียกเก็บ").selectOption("CONSOLIDATED");
    await d.getByRole("button", { name: "บันทึก", exact: true }).click();
    await toastText(a, "บันทึกแล้ว");
    await a.getByRole("button", { name: "ดูรายละเอียด" }).first().click();
    d = a.getByRole("dialog");
    await d.getByRole("button", { name: "ตั้งราคา" }).click();
    const price = dlg(a, "ตั้งราคาตามสัญญา");
    await price.getByLabel("ราคา (บาท)").fill("400");
    await price.getByRole("button", { name: "บันทึก", exact: true }).click();
    await a.getByRole("dialog").getByText("฿400.00").first().waitFor();
    await a.keyboard.press("Escape");
    await a.getByRole("button", { name: "เปิดใช้งาน", exact: true }).click();
    await toastText(a, "เปิดใช้งานสัญญาแล้ว");
    const agr = (await admin.query("SELECT id,status,template_snapshot,sla_snapshot FROM service_agreements WHERE tenant_id=$1", [A.owner.tenant_id])).rows[0];
    assert.equal(agr.status, "ACTIVE");
    assert.ok(agr.template_snapshot.includes("ข้อความทดสอบ") && agr.sla_snapshot.response_minutes === 30, "approved wording and SLA are snapshotted at activation");
    await shot(a, "m04-b2b-desktop.png");
    // contract booking, recurring schedule, SLA scan and statement through the API (the same engine the UI calls)
    const corp = (await admin.query("SELECT id FROM customers WHERE tenant_id=$1 AND kind='CORPORATE'", [A.owner.tenant_id])).rows[0];
    const site = await must("POST", "/api/sites", { name: "สาขาลูกค้า", address: "Synthetic", customer_id: corp.id }, A.owner, 201);
    const items = [{ service_id: A.svc.id, quantity: 1 }];
    const job = await must("POST", "/api/jobs", { date: day(3), minute: 600, site_id: site.id, customer_id: corp.id, items, agreement_id: agr.id, technician_id: A.tech.user_id }, A.owner, 201);
    assert.equal(job.price_satang, 40000, "contract price applies through the same booking engine");
    await admin.query("UPDATE jobs SET sla_response_due_at=now()-interval '2 hours' WHERE id=$1", [job.id]);
    await nav(a, "สัญญาองค์กรและ SLA");
    await a.getByRole("tab", { name: /SLA และการผิด SLA/ }).click();
    await a.getByRole("button", { name: "ตรวจสอบ SLA ตอนนี้" }).click();
    await a.getByText("ผิด SLA", { exact: false }).first().waitFor();
    await a.getByRole("cell", { name: "ตอบรับ", exact: true }).first().waitFor();
    assert.equal((await admin.query("SELECT count(*)::int n FROM sla_breaches WHERE job_id=$1", [job.id])).rows[0].n, 1);

    // ---------------------------------------------------------------- 2. Skills and certification (UI)
    step = "skills and certification";
    await nav(a, "ทักษะและทีมช่าง");
    await a.getByRole("button", { name: "เพิ่มทักษะ" }).click();
    d = dlg(a, "เพิ่มทักษะ");
    await d.getByLabel("รหัส (a-z, 0-9, -)").fill("gas");
    await d.getByLabel("ชื่อ", { exact: true }).fill("งานระบบแก๊ส");
    await d.getByRole("button", { name: "บันทึก", exact: true }).click();
    await a.getByRole("cell", { name: "gas", exact: true }).waitFor();
    const techEmail = (await admin.query("SELECT email FROM users WHERE id=$1", [A.tech.user_id])).rows[0].email;
    const techSession = await loginApi(A.owner.slug, techEmail);
    const t = await tenantPage(techSession, { width: 390, height: 844 }, "technician-mobile");
    await nav(t, "ทักษะและทีมช่าง");
    await t.getByRole("button", { name: "ส่งใบรับรอง" }).click();
    d = dlg(t, "ส่งใบรับรองเพื่อให้ตรวจสอบ");
    await d.getByLabel("ชื่อใบรับรอง").fill("ใบรับรองช่างแก๊ส (ข้อมูลทดสอบ)");
    await d.getByRole("button", { name: "ส่ง", exact: true }).click();
    await t.getByRole("cell", { name: "รอตรวจสอบ" }).waitFor();
    await noOverflow(t, "technician skills mobile");
    await nav(a, "ทักษะและทีมช่าง");
    await a.getByRole("tab", { name: /^ใบรับรอง$/ }).click();
    await a.getByRole("button", { name: "ยืนยัน", exact: true }).click();
    d = dlg(a, "ยืนยันใบรับรอง (ตรวจเอกสารโดยเจ้าหน้าที่)");
    await d.getByLabel("บันทึกการตรวจสอบ").fill("ตรวจเอกสารต้นฉบับแล้ว (ข้อมูลทดสอบ)");
    await d.getByRole("button", { name: "ยืนยัน", exact: true }).click();
    await a.getByRole("cell", { name: "ยืนยันแล้ว (ตรวจโดยเจ้าหน้าที่)" }).waitFor();
    assert.equal((await admin.query("SELECT verification_method FROM technician_certifications WHERE tenant_id=$1", [A.owner.tenant_id])).rows[0].verification_method, "MANUAL_REVIEW");

    // ---------------------------------------------------------------- 3. Provider onboarding (tenant B in the UI, platform approval in the console)
    step = "provider onboarding";
    const platform = await open([], { width: 1280, height: 900 }, "platform", "/platform.html");
    await platform.getByLabel("อีเมล").fill(root.email);
    await platform.getByLabel("รหัสผ่าน").fill(PASSWORD);
    await platform.getByRole("button", { name: "เข้าสู่ระบบ", exact: true }).click();
    await tab(platform, "ผู้ให้บริการเครือข่าย");
    await platform.getByRole("button", { name: "เพิ่มหมวด" }).click();
    d = dlg(platform, "เพิ่มหมวดบริการ");
    await d.getByLabel("รหัส", { exact: true }).fill("hvac");
    await d.getByLabel("ชื่อ", { exact: true }).fill("งานแอร์");
    await d.getByRole("button", { name: "บันทึก", exact: true }).click();
    await platform.getByRole("cell", { name: "hvac", exact: true }).waitFor();
    const b = await tenantPage(B.owner, { width: 1280, height: 900 }, "owner-b");
    await nav(b, "เครือข่ายผู้ให้บริการ");
    await b.getByRole("button", { name: "สร้างโปรไฟล์" }).click();
    d = dlg(b, "สร้างโปรไฟล์ผู้ให้บริการ");
    await d.getByLabel("ชื่อที่แสดง").fill("ร้านผู้ให้บริการ M04");
    await d.getByRole("button", { name: "บันทึก", exact: true }).click();
    await b.getByText("ร้านผู้ให้บริการ M04").first().waitFor();
    await b.getByRole("button", { name: "ตั้งบริการ" }).click();
    d = dlg(b, "บริการที่ให้");
    await d.getByLabel("งานแอร์").check();
    await d.getByRole("button", { name: "บันทึก", exact: true }).click();
    await b.getByRole("button", { name: "ตั้งพื้นที่" }).click();
    d = dlg(b, "พื้นที่ให้บริการ");
    await d.getByLabel("พื้นที่อื่น (รหัส a-z, 0-9, - คั่นด้วยจุลภาค)").fill("bkk");
    await d.getByRole("button", { name: "บันทึก", exact: true }).click();
    await b.getByRole("button", { name: "โหมดรับงาน" }).click();
    d = dlg(b, "โหมดรับงาน");
    await d.getByLabel("รับข้อเสนองานเจาะจง").check();
    await d.getByLabel("รับงานด่วนแลกเปลี่ยน").check();
    await d.getByRole("button", { name: "บันทึก", exact: true }).click();
    await b.getByRole("button", { name: "ยื่นขออนุมัติเข้าร่วม" }).click();
    await b.getByText("SUBMITTED", { exact: false }).or(b.getByText("ส่งขออนุมัติแล้ว")).first().waitFor();
    await tab(platform, "ผู้ให้บริการเครือข่าย");
    await platform.getByRole("button", { name: "อนุมัติเข้าร่วม" }).click();
    d = dlg(platform, "อนุมัติเข้าร่วมเครือข่าย");
    await d.getByLabel("บันทึก").fill("อนุมัติในสภาพแวดล้อมทดสอบ");
    await d.getByRole("button", { name: "อนุมัติ", exact: true }).click();
    await platform.getByRole("button", { name: "ยืนยันตัวตน/คุณวุฒิ" }).click();
    d = dlg(platform, "บันทึกผลการตรวจสอบ");
    await d.getByLabel("วิธีตรวจสอบ").selectOption("SYNTHETIC_FIXTURE");
    await d.getByLabel("บันทึก", { exact: true }).fill("ข้อมูลทดสอบ ไม่ใช่การตรวจสอบจริง");
    await d.getByRole("button", { name: "บันทึก", exact: true }).click();
    await platform.getByText("VERIFIED · SYNTHETIC_FIXTURE").waitFor();
    await shot(platform, "m04-platform-network-desktop.png");
    const provider = (await admin.query("SELECT id,participation,verification,verification_method FROM provider_profiles WHERE owner_tenant_id=$1", [B.owner.tenant_id])).rows[0];
    assert.deepEqual([provider.participation, provider.verification, provider.verification_method], ["ACTIVE", "VERIFIED", "SYNTHETIC_FIXTURE"], "verification is labelled as synthetic; no real KYC is claimed");

    // ---------------------------------------------------------------- 4. Consumer request -> quotation -> award -> scheduling (portal + tenant UI)
    step = "consumer register";
    const portal = await open([], { width: 1280, height: 900 }, "consumer-portal", "/portal.html");
    await portal.getByRole("button", { name: "สมัครใช้งาน" }).click();
    await portal.getByLabel("ชื่อ", { exact: true }).fill("ผู้ใช้บริการทดสอบ");
    await portal.getByLabel("อีเมล").fill(`consumer-${crypto.randomUUID().slice(0, 6)}@example.test`);
    await portal.getByLabel("รหัสผ่าน (อย่างน้อย 12 ตัวอักษร)").fill(PASSWORD);
    await portal.locator("form").getByRole("button", { name: "สมัคร", exact: true }).click();
    await portal.getByRole("navigation", { name: "เมนูพอร์ทัล" }).waitFor();
    await portal.locator("[data-network=active]").waitFor();
    await tab(portal, "คำขอของฉัน");
    await portal.getByRole("button", { name: "สร้างคำขอ" }).click();
    d = dlg(portal, "สร้างคำขอใช้บริการ");
    await d.getByLabel("ประเภทบริการ").selectOption({ label: "งานแอร์" }); // the catalogue now has other categories first (migration 068)
    await d.getByLabel("หัวข้อ").fill("ล้างแอร์ 2 เครื่อง");
    await d.getByLabel("ชื่อผู้ติดต่อ").fill("สมชาย ทดสอบ");
    await d.getByLabel("โทรศัพท์").fill("0811112222");
    await d.getByLabel("ที่อยู่หน้างาน").fill("99 ถนนทดสอบ (สังเคราะห์)");
    await d.getByRole("button", { name: "ส่งคำขอ", exact: true }).click();
    await portal.getByRole("cell", { name: "ล้างแอร์ 2 เครื่อง" }).waitFor();
    step = "provider quotation";
    await nav(b, "เครือข่ายผู้ให้บริการ");
    await b.getByText("ล้างแอร์ 2 เครื่อง").waitFor();
    const pii = await b.locator("main").innerText();
    assert.ok(!pii.includes("0811112222") && !pii.includes("99 ถนนทดสอบ"), "no customer contact data before an award");
    await b.getByRole("button", { name: "เสนอราคา" }).click();
    d = dlg(b, "เสนอราคา: ล้างแอร์ 2 เครื่อง");
    await d.getByLabel("ราคา (บาท)").fill("450");
    await d.getByLabel("ระยะเวลา (นาที)").fill("60");
    await d.getByRole("button", { name: "ส่งใบเสนอราคา", exact: true }).click();
    await toastText(b, "บันทึกแล้ว");
    step = "consumer selects";
    await tab(portal, "คำขอของฉัน");
    await portal.getByRole("button", { name: "เปรียบเทียบใบเสนอราคา" }).click();
    d = dlg(portal, "เปรียบเทียบใบเสนอราคา");
    await d.getByLabel("เลือกผู้ให้บริการ").selectOption({ index: 0 });
    await d.getByRole("button", { name: "เลือกผู้ให้บริการนี้" }).click();
    await portal.getByText("บันทึกแล้ว").first().waitFor();
    step = "provider accepts and schedules";
    await nav(b, "เครือข่ายผู้ให้บริการ");
    await b.getByRole("button", { name: "รับงาน", exact: true }).click();
    await b.getByRole("button", { name: "จัดตารางงาน" }).waitFor();
    await b.getByRole("button", { name: "ดูข้อมูลติดต่อลูกค้า" }).click();
    await b.locator("#toast").getByText("สมชาย ทดสอบ").waitFor();
    await b.getByRole("button", { name: "จัดตารางงาน" }).click();
    d = dlg(b, "จัดตารางงานในปฏิทินของร้าน");
    await d.getByLabel("วันที่").fill(day(5));
    await d.getByLabel("เวลา (HH:MM)").fill("10:00");
    await d.getByRole("button", { name: "บันทึก", exact: true }).click();
    await until(async () => (await admin.query("SELECT count(*)::int n FROM jobs WHERE tenant_id=$1 AND source='MARKETPLACE'", [B.owner.tenant_id])).rows[0].n === 1, "marketplace job");
    const mj = (await admin.query("SELECT id,source,price_satang,marketplace_fee_satang FROM jobs WHERE tenant_id=$1 AND source='MARKETPLACE'", [B.owner.tenant_id])).rows[0];
    assert.deepEqual([mj.price_satang, mj.marketplace_fee_satang], [45000, 0], "awarded price; no commission invented");
    await shot(b, "m04-provider-awards-desktop.png");
    step = "completion and claim";
    await admin.query("UPDATE jobs SET state='COMPLETION_SUBMITTED' WHERE id=$1", [mj.id]); // fixture: lifecycle transitions are covered by workflow tests
    await nav(b, "เครือข่ายผู้ให้บริการ");
    await b.getByRole("button", { name: "รายงานความคืบหน้า" }).click();
    d = dlg(b, "รายงานความคืบหน้า");
    await d.getByLabel("สถานะ").selectOption("COMPLETED");
    await d.getByRole("button", { name: "บันทึก", exact: true }).click();
    await until(async () => (await admin.query("SELECT status FROM engagements")).rows[0]?.status === "COMPLETED", "engagement completed");
    await tab(portal, "งานของฉัน");
    await portal.locator("table").getByRole("button", { name: "แจ้งปัญหา" }).click();
    d = dlg(portal, "แจ้งปัญหา");
    await d.getByLabel("หัวข้อ").fill("ล้างแอร์แล้วยังมีกลิ่น");
    await d.getByLabel("รายละเอียด").fill("หลังล้างแล้วยังมีกลิ่นอับจากเครื่อง");
    await d.getByRole("button", { name: "ส่งเรื่อง", exact: true }).click();
    await toastText(portal, "บันทึกแล้ว");
    await tab(portal, "แจ้งปัญหา");
    await portal.getByRole("cell", { name: "ล้างแอร์แล้วยังมีกลิ่น" }).waitFor();
    await tab(platform, "เคลมเครือข่าย");
    await platform.getByRole("button", { name: "เปิด", exact: true }).first().click();
    const claimDlg = platform.getByRole("dialog");
    await claimDlg.getByRole("button", { name: "เริ่มตรวจสอบ" }).click();
    await claimDlg.getByRole("button", { name: "สรุปผลการตรวจสอบ" }).click();
    d = dlg(platform, "สรุปผลการตรวจสอบ");
    await d.getByLabel("ข้อค้นพบ").fill("ตรวจคำชี้แจงและหลักฐานของทั้งสองฝ่ายแล้ว (ข้อมูลทดสอบ)");
    await d.getByRole("button", { name: "บันทึก", exact: true }).click();
    await platform.getByRole("dialog").getByRole("button", { name: "เพิ่มหลักฐาน" }).click();
    d = dlg(platform, "เพิ่มหลักฐาน");
    await d.getByLabel("รายละเอียด").fill("บันทึกจากเจ้าหน้าที่แพลตฟอร์ม");
    await d.getByRole("button", { name: "บันทึก", exact: true }).click();
    await platform.getByRole("dialog").getByRole("button", { name: "บันทึกคำวินิจฉัย" }).click();
    d = dlg(platform, "บันทึกคำวินิจฉัย");
    await d.getByLabel("ผู้รับผิดชอบ").selectOption("UNDETERMINED");
    await d.getByLabel("เหตุผล (อย่างน้อย 10 ตัวอักษร)").fill("หลักฐานยังไม่พอที่จะระบุผู้รับผิดชอบได้แน่ชัด");
    await d.getByRole("button", { name: "บันทึก", exact: true }).click();
    await until(async () => (await admin.query("SELECT count(*)::int n FROM claim_resolutions")).rows[0].n === 1, "resolution");
    assert.equal((await admin.query("SELECT settlement_state FROM claim_resolutions")).rows[0].settlement_state, "NOT_AUTHORIZED");
    assert.equal((await admin.query("SELECT count(*)::int n FROM payments")).rows[0].n, 0, "no money moves");
    await tab(portal, "แจ้งปัญหา");
    await portal.getByRole("button", { name: "เปิด", exact: true }).click();
    await portal.getByRole("dialog").getByText("UNDETERMINED", { exact: false }).or(portal.getByRole("dialog").getByText("ยังระบุไม่ได้")).first().waitFor();
    await shot(portal, "m04-consumer-claim-desktop.png");
    await portal.keyboard.press("Escape");

    // ---------------------------------------------------------------- 5. Privacy: consent, withdrawal, export (portal)
    step = "privacy";
    await h.request("POST", "/api/platform/login", { email: root.email, password: PASSWORD }).then((r) => must("POST", "/api/platform/cdp/purposes", { code: "promo", name: "ข้อเสนอพิเศษ", category: "MARKETING" }, { cookie: r.cookie, csrf: r.data.csrf_token }, 201));
    await tab(portal, "ข้อมูลส่วนบุคคล");
    await portal.getByRole("button", { name: "ตั้งค่าการยินยอม" }).click();
    d = dlg(portal, "ตั้งค่าการยินยอม");
    await d.getByLabel("การตัดสินใจ").selectOption("GRANTED");
    await d.getByRole("button", { name: "บันทึก", exact: true }).click();
    await portal.getByRole("cell", { name: "ให้ความยินยอม" }).waitFor();
    await portal.getByRole("button", { name: "ตั้งค่าการยินยอม" }).click();
    d = dlg(portal, "ตั้งค่าการยินยอม");
    await d.getByLabel("การตัดสินใจ").selectOption("WITHDRAWN");
    await d.getByRole("button", { name: "บันทึก", exact: true }).click();
    await portal.getByRole("cell", { name: "ถอนความยินยอม" }).waitFor();
    const [download] = await Promise.all([portal.waitForEvent("download"), portal.getByRole("button", { name: "ดาวน์โหลดข้อมูลของฉัน" }).click()]);
    const exported = JSON.parse(fs.readFileSync(await download.path(), "utf8"));
    assert.deepEqual(exported.consents.map((c) => c.status), ["GRANTED", "WITHDRAWN"], "consent history is complete");
    assert.equal((await admin.query("SELECT count(*)::int n FROM cdp_identifiers WHERE value_hash LIKE '%@%'")).rows[0].n, 0, "identifiers are stored as hashes only");

    // ---------------------------------------------------------------- 6. Responsive pass (mobile) and exposure checks
    step = "responsive";
    const ownerA = await tenantPage(A.owner, { width: 390, height: 844 }, "owner-a-mobile");
    for (const label of ["สัญญาองค์กรและ SLA", "ทักษะและทีมช่าง", "เคลมและข้อร้องเรียน", "เครือข่ายผู้ให้บริการ"]) { await nav(ownerA, label); await noOverflow(ownerA, "owner mobile " + label); }
    await shot(ownerA, "m04-network-mobile.png");
    const portalMobile = await open([["ff_network", (await portal.context().cookies()).find((c) => c.name === "ff_network").value]], { width: 390, height: 844 }, "portal-mobile", "/portal.html");
    await portalMobile.getByRole("navigation", { name: "เมนูพอร์ทัล" }).waitFor();
    for (const label of ["คำขอของฉัน", "งานของฉัน", "แจ้งปัญหา", "ข้อมูลส่วนบุคคล"]) { await tab(portalMobile, label); await noOverflow(portalMobile, "portal mobile " + label); }
    await shot(portalMobile, "m04-portal-mobile.png");
    const platformMobile = await open([], { width: 390, height: 844 }, "platform-mobile", "/platform.html");
    await platformMobile.getByLabel("อีเมล").fill(root.email);
    await platformMobile.getByLabel("รหัสผ่าน").fill(PASSWORD);
    await platformMobile.getByRole("button", { name: "เข้าสู่ระบบ", exact: true }).click();
    for (const label of ["ผู้ให้บริการเครือข่าย", "งานที่ FindFix จัดการ", "เคลมเครือข่าย", "ความเป็นส่วนตัว", "คำขอเปลี่ยนแพ็กเกจ"]) { await tab(platformMobile, label); await noOverflow(platformMobile, "platform mobile " + label); }
    // gated capabilities are never commercially active for ordinary staff
    assert.equal((await admin.query("SELECT value FROM platform_settings WHERE key='cdp_projection_active'")).rows[0].value, false, "platform projection stays inactive");
    assert.deepEqual(errors, [], "no unexpected browser console or page errors");
    console.log("M04 browser journey PASS");
  } catch (e) {
    console.error(`M04 browser journey FAILED at step: ${step}`);
    if (errors.length) console.error("browser errors:", errors);
    for (const [i, p] of pages.entries()) await p.screenshot({ path: path.join(failures, `m04-failure-${i}.png`), fullPage: true }).catch(() => {});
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
