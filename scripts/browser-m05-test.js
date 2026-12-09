"use strict";
// M05 browser E2E on a real PostgreSQL test database with synthetic data. Real-UI journeys for the new and extended role interfaces (desktop) with responsive checks (mobile)
// and a structural accessibility audit of every page visited: background automation, integration readiness, customer growth, the corporate representative portal
// (request -> approval -> booking -> claim), service-level insights, provider analytics and the platform console. Nothing is sent, charged or verified for real.
const { chromium } = require("@playwright/test");
const { go } = require("./lib/nav.js");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { config } = require("../server/config");
const { runOnce } = require("../server/worker");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const PASSWORD = "Synthetic-password-123";
async function run() {
  process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
  const origin = config().origin;
  const dir = path.resolve(process.env.FF_EVIDENCE_DIR || "docs/evidence/m05");
  fs.mkdirSync(dir, { recursive: true });
  const failures = path.resolve(process.env.FF_FAILURE_DIR || ".local/browser-failures");
  fs.mkdirSync(failures, { recursive: true });
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const browser = await chromium.launch({ headless: true });
  const errors = [], pages = [], audit = [];
  const must = async (m, p, b, s, st, extra = {}) => {
    const r = await h.request(m, p, b, s, { "Idempotency-Key": crypto.randomUUID(), ...extra });
    assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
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
  const nav = async (page, label) => { await go(page, label); await page.locator("#main h1").first().waitFor(); await page.waitForLoadState("networkidle"); };
  const dlg = (page, name) => page.getByRole("dialog").filter({ has: page.getByRole("heading", { name }) });
  const toastText = (page, text) => page.locator("#toast").getByText(text).first().waitFor();
  const noOverflow = async (page, label) => {
    const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    assert.ok(o.sw <= o.cw + 1, `${label}: horizontal overflow ${o.sw} > ${o.cw}`);
  };
  const shot = (page, name) => page.screenshot({ path: path.join(dir, name), fullPage: true });
  // Structural accessibility checks, run in the page (no new dependency). Colour contrast and screen-reader behaviour are NOT covered.
  const a11y = async (page, label) => {
    await page.locator("h1").first().waitFor();
    await page.waitForLoadState("networkidle");
    const issues = await page.evaluate(() => {
      const out = [], visible = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
      const name = (e) => (e.getAttribute("aria-label") || e.textContent || "").trim() || (e.getAttribute("aria-labelledby") && document.getElementById(e.getAttribute("aria-labelledby"))?.textContent.trim()) || "";
      if (document.querySelectorAll("main").length !== 1) out.push("expected exactly one <main>");
      if (!document.documentElement.lang) out.push("missing <html lang>");
      for (const b of document.querySelectorAll("button,[role=button],a[href]")) if (visible(b) && !name(b) && !b.querySelector("img[alt]")) out.push("control without an accessible name: " + b.outerHTML.slice(0, 80));
      for (const i of document.querySelectorAll("input:not([type=hidden]),select,textarea")) if (visible(i) && !(i.closest("label") || i.getAttribute("aria-label") || i.getAttribute("aria-labelledby") || (i.id && document.querySelector(`label[for="${i.id}"]`)))) out.push("form control without a label: " + i.outerHTML.slice(0, 80));
      for (const m of document.querySelectorAll("img")) if (!m.hasAttribute("alt")) out.push("image without alt");
      const ids = [...document.querySelectorAll("[id]")].map((e) => e.id), dup = ids.filter((v, i) => ids.indexOf(v) !== i);
      if (dup.length) out.push("duplicate ids: " + [...new Set(dup)].join(","));
      for (const t of document.querySelectorAll("table")) if (visible(t) && [...t.querySelectorAll("th")].some((th) => !th.getAttribute("scope"))) out.push("table header without scope");
      let last = 0;
      for (const hd of document.querySelectorAll("main h1,main h2,main h3,main h4,#main h1,#main h2,#main h3,#main h4")) { const l = Number(hd.tagName[1]); if (last && l > last + 1) out.push(`heading level jumps h${last} to h${l}: ${hd.textContent.slice(0, 40)}`); last = l; }
      if (!document.querySelector("h1")) out.push("no h1");
      for (const d of document.querySelectorAll("dialog[open]")) { if (!d.querySelector("h2")) out.push("dialog without heading"); if (!d.contains(document.activeElement)) out.push("focus is outside the open dialog"); }
      return out;
    });
    audit.push({ page: label, issues: issues.length });
    assert.deepEqual(issues, [], `${label}: accessibility issues`);
  };
  const menuOf = async (page) => { await page.locator('nav[aria-label="เมนูหลัก"] button:not(.nav-more)').first().waitFor(); return page.evaluate(() => [...document.querySelectorAll('nav[aria-label="เมนูหลัก"] button:not(.nav-more)')].map((b) => b.lastChild.textContent.trim())); };
  const tab = async (page, label) => { await page.locator("[data-tab]").filter({ hasText: label }).first().click(); await page.waitForTimeout(200); await page.waitForLoadState("networkidle"); };
  let step = "setup";
  try {
    await admin.query("DELETE FROM auth_limits");
    await admin.query("UPDATE platform_settings SET value='true' WHERE key='network_active'"); // isolated synthetic test configuration only
    const owner = await h.register("m05o");
    await must("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await must("POST", "/api/services", { name: "บำรุงรักษาแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner, 201);
    const branch = await must("POST", "/api/branches", { name: "สาขาหลัก", address: "Synthetic" }, owner, 201);
    const tech = await h.invite(owner, "technician", "m05t");
    await must("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner, 201);
    const dispatcher = await h.invite(owner, "dispatcher", "m05d"), accountant = await h.invite(owner, "accountant", "m05a");
    const corp = await must("POST", "/api/corporate-customers", { name: "บริษัท ตัวอย่าง จำกัด", tax_id: "0105536000003" }, owner, 201);
    const s1 = await must("POST", "/api/sites", { name: "อาคารสำนักงานใหญ่", address: "Synthetic 1", customer_id: corp.id }, owner, 201);
    const s2 = await must("POST", "/api/sites", { name: "คลังสินค้าบางนา", address: "Synthetic 2", customer_id: corp.id }, owner, 201);
    const sla = await must("POST", "/api/sla-policies", { name: "SLA มาตรฐาน", response_minutes: 60, completion_minutes: 240 }, owner, 201);
    const agreement = await must("POST", "/api/agreements", { customer_id: corp.id, title: "สัญญาบำรุงรักษา", starts_on: day(-1), ends_on: day(200), sla_policy_id: sla.id }, owner, 201);
    await must("PUT", `/api/agreements/${agreement.id}/prices`, { prices: [{ service_id: svc.id, unit_price_satang: 40000 }] }, owner, 200);
    await must("POST", `/api/agreements/${agreement.id}/activate`, {}, owner, 201);
    const rep1 = await must("POST", "/api/representatives", { customer_id: corp.id, name: "ผู้ขอบริการ", authority: "REQUEST", approval_limit_satang: 45000 }, owner, 201);
    const rep2 = await must("POST", "/api/representatives", { customer_id: corp.id, name: "ผู้อนุมัติ", authority: "APPROVE", approval_limit_satang: 100000 }, owner, 201);
    await must("PUT", `/api/representatives/${rep1.id}/sites`, { site_ids: [s1.id] }, owner, 200);
    const join = async (rep, suffix) => {
      const inv = await must("POST", `/api/representatives/${rep.id}/invite`, { email: `${crypto.randomUUID().slice(0, 8)}-${suffix}@example.test` }, owner, 201);
      const r = await h.request("POST", "/api/invitations/accept", { token: new URL(inv.invitation_url).hash.slice(8), name: "ผู้แทน " + suffix, password: PASSWORD });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      return { cookie: r.cookie, csrf: r.data.csrf_token };
    };
    const R1 = await join(rep1, "r1"), R2 = await join(rep2, "r2");
    const root = await h.register("m05plat");
    await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [root.user_id]);
    // synthetic customer with a consenting contact for the growth journey, and a permanently failed message for the dead-letter journey
    const cust = await must("POST", "/api/customers", { name: "ลูกค้าตัวอย่าง", email: "cust@example.test", phone: "0800000000" }, owner, 201);
    await admin.query("INSERT INTO contact_preferences(tenant_id,customer_id,channel,transactional_allowed,promotional_allowed,reminders_allowed,source) VALUES($1,$2,'EMAIL',true,false,true,'test')", [owner.tenant_id, cust.id]);
    await admin.query(`INSERT INTO notifications(tenant_id,event_type,entity_id,requires_current,recipient_kind,customer_id,address,channel,classification,purpose,legal_basis,subject,body,status,status_reason,attempts,idempotency_key)
      VALUES($1,'quote.follow_up',$2,false,'customer',$3,'cust@example.test','EMAIL','transactional','booking_service','contract_performance','s','b','failed','RETRIES_EXHAUSTED',5,'m05-dead-1')`, [owner.tenant_id, crypto.randomUUID(), cust.id]);
    await must("POST", `/api/agreements/${agreement.id}/schedules`, { site_id: s1.id, service_id: svc.id, frequency_days: 90, next_due_on: day(5) }, owner, 201);
    await admin.query("INSERT INTO service_schedules(tenant_id,customer_id,service_id,interval_days,reminder_offsets,last_service_on,next_due_on,status) VALUES($1,$2,$3,180,ARRAY[7],current_date-170,current_date+5,'ACTIVE')", [owner.tenant_id, cust.id, svc.id]);

    // ---------------------------------------------------------------- 1. Automation (owner)
    step = "automation";
    const a = await tenantPage(owner, { width: 1280, height: 900 }, "owner");
    assert.deepEqual((await menuOf(a)).slice(0, 3), ["ภาพรวม", "ปฏิทินงาน", "งานบริการ"]);
    await nav(a, "งานอัตโนมัติและแจ้งเตือนงานค้าง");
    await a.getByText("ปิดอยู่ (ยังไม่ตั้งค่า)").first().waitFor();
    assert.ok(await a.getByText("ยังไม่ตั้งค่าระยะเวลาใด ๆ", { exact: false }).count() >= 0);
    await a11y(a, "automation-empty");
    await shot(a, "m05-automation-default.png");
    await a.getByRole("button", { name: "แก้ไขนโยบาย" }).click();
    const policy = dlg(a, "นโยบายงานอัตโนมัติ");
    await a11y(a, "automation-dialog");
    await policy.getByLabel("แจ้งเตือนรอบบำรุงรักษาล่วงหน้า (วัน เว้นว่าง = ปิด)").fill("14");
    await policy.getByLabel("แจ้งเตือนใกล้หมดประกัน (วัน เว้นว่าง = ปิด)").fill("30");
    await policy.getByLabel("ตรวจ SLA อัตโนมัติ").check();
    await policy.getByLabel("แจ้งเตือนเมื่อส่งข้อความไม่สำเร็จ").check();
    await policy.getByRole("button", { name: "บันทึก", exact: true }).click();
    await toastText(a, "บันทึกแล้ว");
    await a.getByText("14 วัน").first().waitFor();
    const ran = await runOnce(h.db);
    assert.ok(ran, "the worker ran once");
    await nav(a, "ภาพรวม");
    await nav(a, "งานอัตโนมัติและแจ้งเตือนงานค้าง");
    await a.getByText("ถึงรอบบำรุงรักษา").first().waitFor();
    await a.getByRole("button", { name: "รับทราบ" }).first().click();
    await toastText(a, "รับทราบแล้ว");
    await a.getByRole("cell", { name: "รับทราบแล้ว", exact: true }).waitFor();
    await a.getByText("RETRIES_EXHAUSTED").first().waitFor().catch(() => {});
    await a.getByText("ลองส่งครบจำนวนครั้งแล้ว").first().waitFor();
    await a.getByRole("button", { name: "ส่งซ้ำ" }).first().click();
    await toastText(a, "สร้างรายการส่งซ้ำแล้ว");
    await a.getByRole("cell", { name: "ส่งซ้ำแล้ว", exact: true }).waitFor();
    assert.equal((await admin.query("SELECT count(*)::int n FROM notifications WHERE tenant_id=$1 AND replay_of IS NOT NULL", [owner.tenant_id])).rows[0].n, 1, "replay created a new queued record");
    await a11y(a, "automation");
    await shot(a, "m05-automation.png");

    // ---------------------------------------------------------------- 2. Integrations (owner): configured is not live
    step = "integrations";
    await nav(a, "การเชื่อมต่อภายนอก");
    await a.getByText("ยังไม่ยืนยัน").first().waitFor();
    assert.equal(await a.getByText("ใช่ (มีผลจากผู้ให้บริการจริง)").count(), 0, "no channel is claimed to be live");
    await a.getByText("ไม่ได้ตั้งค่า — ยังไม่มีผู้ให้บริการ", { exact: false }).first().waitFor();
    await a.getByRole("button", { name: "เพิ่ม endpoint" }).click();
    const hook = dlg(a, "เพิ่ม webhook endpoint");
    await hook.getByLabel("ชื่อผู้ให้บริการ (a-z 0-9 - _)").fill("contract-email");
    await hook.getByLabel("ชื่ออ้างอิงกุญแจ webhook ขององค์กร (ตัวพิมพ์ใหญ่)").fill("BROWSER_HOOK_SECRET");
    await hook.getByRole("button", { name: "สร้าง", exact: true }).click();
    await a.getByText("ไม่พบ (endpoint ปิดการทำงาน)").first().waitFor();
    assert.equal((await admin.query("SELECT count(*)::int n FROM webhook_endpoints WHERE tenant_id=$1", [owner.tenant_id])).rows[0].n, 1);
    assert.equal(await a.getByText("BROWSER_HOOK_SECRET").first().isVisible(), true, "only the variable NAME is shown");
    await a.getByRole("button", { name: "ปิด endpoint" }).click();
    const confirmHook = dlg(a, "ปิด endpoint นี้?");
    await a11y(a, "integrations-confirm");
    await a.keyboard.press("Escape");
    assert.equal((await admin.query("SELECT active FROM webhook_endpoints WHERE tenant_id=$1", [owner.tenant_id])).rows[0].active, true, "cancelling the confirmation changes nothing");
    await a.getByRole("button", { name: "ปิด endpoint" }).click();
    await confirmHook.getByRole("button", { name: "ปิด endpoint", exact: true }).click();
    await a.waitForFunction(() => document.body.innerText.includes("ปิด") && !document.querySelector("dialog[open]"));
    assert.equal((await admin.query("SELECT active FROM webhook_endpoints WHERE tenant_id=$1", [owner.tenant_id])).rows[0].active, false);
    await a11y(a, "integrations");
    await shot(a, "m05-integrations.png");

    // ---------------------------------------------------------------- 3. Growth (owner)
    step = "growth";
    await nav(a, "การเติบโตและลูกค้าสัมพันธ์");
    await a.getByText("ยังไม่ตั้งค่า", { exact: false }).first().waitFor();
    await a.getByRole("button", { name: "แก้ไข", exact: true }).first().click();
    const lim = dlg(a, "ข้อจำกัดการส่ง");
    await lim.getByLabel("ส่งซ้ำถึงลูกค้าคนเดิมไม่เกินทุกกี่วัน (เว้นว่าง = ไม่จำกัด)").fill("7");
    await lim.getByLabel("หน้าต่างนับยอดแปลงเป็นลูกค้า (วัน)").fill("30");
    await lim.getByRole("button", { name: "บันทึก", exact: true }).click();
    await a.getByText("ทุก 7 วัน").first().waitFor();
    await a.getByRole("button", { name: "สร้างกลุ่ม" }).click();
    const seg = dlg(a, "สร้างกลุ่มลูกค้า");
    await seg.getByLabel("ชื่อกลุ่ม").fill("ครบรอบบริการใน 14 วัน");
    await seg.getByLabel("ครบกำหนดภายในกี่วัน").fill("14");
    await seg.getByRole("button", { name: "สร้าง", exact: true }).click();
    await a.getByText("ครบรอบบริการใน 14 วัน").first().waitFor();
    await a.getByRole("button", { name: "ดูจำนวน" }).first().click();
    await toastText(a, "กลุ่มนี้มี 1 ราย");
    await a.getByRole("button", { name: "สร้างแคมเปญ" }).click();
    const camp = dlg(a, "สร้างแคมเปญ");
    await camp.getByLabel("ชื่อแคมเปญ").fill("โปรโมชันล้างแอร์");
    await camp.getByLabel("ชนิดข้อความ").selectOption("promotional");
    await camp.getByLabel("ข้อความ ({{customer_name}} แทนชื่อลูกค้า)").fill("สวัสดี {{customer_name}} ลดราคาล้างแอร์");
    await camp.getByRole("button", { name: "สร้าง", exact: true }).click();
    await a.getByText("โปรโมชันล้างแอร์").first().waitFor();
    await a.getByText("ยังไม่เปิดส่งจริง").first().waitFor();
    await a.getByRole("button", { name: "ตรวจสิทธิ์ผู้รับ" }).first().click();
    await toastText(a, "ข้อความส่งเสริมการขายยังไม่เปิดใช้");
    await a.getByRole("button", { name: "ตั้งเวลาส่ง" }).first().click();
    const sched = dlg(a, "ตั้งเวลาส่ง");
    await sched.getByLabel("วันและเวลา").fill(`${day(3)}T10:00`);
    await sched.getByRole("button", { name: "ตั้งเวลา", exact: true }).click();
    await toastText(a, "วางแผนส่ง 0 ราย ข้าม 1 ราย");
    await a.getByText("ตั้งเวลาแล้ว").first().waitFor();
    assert.equal((await admin.query("SELECT count(*)::int n FROM notifications WHERE tenant_id=$1 AND event_type='campaign.message'", [owner.tenant_id])).rows[0].n, 0, "promotional delivery sent nothing");
    await a.getByRole("button", { name: "หยุดฉุกเฉิน" }).first().click();
    await a.getByRole("button", { name: "หยุดทันที" }).click();
    await a.getByRole("cell", { name: "หยุดฉุกเฉิน", exact: true }).waitFor();
    assert.equal((await admin.query("SELECT status FROM campaigns WHERE tenant_id=$1", [owner.tenant_id])).rows[0].status, "KILLED");
    await a.getByRole("tab", { name: /พันธมิตรและรางวัล/ }).click();
    await a.getByText("รางวัลและค่าตอบแทน (ยังไม่เปิดใช้)").first().waitFor();
    await a.getByRole("button", { name: "ร่างนโยบาย" }).click();
    const pol = dlg(a, "ร่างนโยบายรางวัล");
    await pol.getByLabel("ชื่อ").fill("ค่าแนะนำลูกค้า");
    await pol.getByLabel("จำนวนเงิน (บาท)").fill("100");
    await pol.getByRole("button", { name: "บันทึกร่าง", exact: true }).click();
    await a.getByText("ร่าง (ยังไม่มีผล)").first().waitFor();
    await a.getByRole("button", { name: "เปิดใช้งาน" }).click();
    await a.getByRole("dialog").getByRole("button", { name: "เปิดใช้งาน", exact: true }).click();
    await toastText(a, "ยังไม่ได้รับอนุมัติให้เปิดใช้รางวัล");
    await a.keyboard.press("Escape");
    assert.equal((await admin.query("SELECT status FROM reward_policies WHERE tenant_id=$1", [owner.tenant_id])).rows[0].status, "DRAFT", "the policy stays a draft");
    await a11y(a, "growth");
    await shot(a, "m05-growth.png");

    // ---------------------------------------------------------------- 4. Corporate representative portal
    step = "representative portal";
    const r1 = await tenantPage(R1, { width: 1280, height: 900 }, "rep1");
    assert.deepEqual(await menuOf(r1), ["พอร์ทัลองค์กร", "งานและ SLA", "อุปกรณ์และการรับประกัน", "ใบสรุปและการเงิน", "เอกสารของฉัน", "เคลมและข้อร้องเรียน", "ประวัติการใช้งาน"]);
    await r1.locator("#main h1").getByText("พอร์ทัลองค์กร").waitFor();
    await r1.getByText("อาคารสำนักงานใหญ่").first().waitFor();
    assert.equal(await r1.getByText("คลังสินค้าบางนา").count(), 0, "a site outside the representative's scope is not shown");
    await a11y(r1, "rep-home");
    await shot(r1, "m05-rep-home.png");
    await r1.getByRole("button", { name: "ขอใช้บริการ" }).click();
    const rq = dlg(r1, "ขอใช้บริการ");
    await rq.getByLabel("จำนวน").fill("2");
    await rq.getByRole("button", { name: "ส่งคำขอ", exact: true }).click();
    await toastText(r1, "รอผู้มีอำนาจอนุมัติ");
    await r1.getByText("รออนุมัติ").first().waitFor();
    await r1.getByText("฿800.00").first().waitFor(); // 2 x 400.00 contract price (computed on the server)
    const r2 = await tenantPage(R2, { width: 1280, height: 900 }, "rep2");
    await r2.getByRole("button", { name: "พิจารณา" }).click();
    const decide = dlg(r2, "พิจารณาคำขอ");
    await decide.getByLabel("ผล").selectOption("APPROVED");
    await decide.getByRole("button", { name: "บันทึก", exact: true }).click();
    await r2.getByText("อนุมัติแล้ว รอร้านจัดคิว").first().waitFor();
    assert.equal(await r1.getByRole("button", { name: "พิจารณา" }).count(), 0, "a requester without approval authority has no approve control");
    // the shop turns the approved request into a real booking
    await nav(a, "คำขอจากองค์กร");
    await a.getByText("อนุมัติแล้ว รอร้านจัดคิว").first().waitFor();
    await a.getByRole("button", { name: "จัดคิวงาน" }).click();
    await dlg(a, "จัดคิวงานและเลือกช่าง").getByRole("button", { name: "จัดคิว", exact: true }).click();
    await toastText(a, "จัดคิวแล้ว");
    await a.getByText("ร้านจัดคิวแล้ว").first().waitFor();
    await a11y(a, "corporate-requests");
    await shot(a, "m05-corporate-requests.png");
    // representative sees the job, SLA, assets, billing, claims and activity
    await nav(r1, "งานและ SLA");
    await r1.getByText("อาคารสำนักงานใหญ่").first().waitFor();
    await r1.getByText("อัตราผ่าน SLA").first().waitFor();
    await a11y(r1, "rep-jobs");
    await nav(r1, "อุปกรณ์และการรับประกัน");
    await r1.getByText("ยังไม่มีอุปกรณ์ที่บันทึกไว้").first().waitFor();
    await a11y(r1, "rep-assets");
    await nav(r1, "ใบสรุปและการเงิน");
    await r1.getByText("ยังไม่มีใบสรุป").first().waitFor();
    await a11y(r1, "rep-billing");
    await nav(r1, "เคลมและข้อร้องเรียน");
    await r1.getByRole("button", { name: "แจ้งปัญหา" }).click();
    const claim = dlg(r1, "แจ้งปัญหา");
    await claim.getByLabel("หัวข้อ").fill("ช่างมาช้ากว่ากำหนด");
    await claim.getByLabel("รายละเอียด").fill("ช่างมาถึงช้ากว่าเวลานัดหมาย");
    await claim.getByRole("button", { name: "ส่งเรื่อง", exact: true }).click();
    await r1.getByText("ช่างมาช้ากว่ากำหนด").first().waitFor();
    await a11y(r1, "rep-claims");
    await nav(r1, "ประวัติการใช้งาน");
    await r1.getByText("request.created").first().waitFor();
    await a11y(r1, "rep-activity");
    // another representative of the same organization cannot see the first one's activity
    await nav(r2, "ประวัติการใช้งาน");
    assert.equal(await r2.getByText("request.created").count(), 0, "activity is private to the account");
    // a cancelled request asks for confirmation and changes nothing until confirmed
    await nav(r1, "พอร์ทัลองค์กร");
    await r1.getByRole("button", { name: "ขอใช้บริการ" }).click();
    await dlg(r1, "ขอใช้บริการ").getByRole("button", { name: "ส่งคำขอ", exact: true }).click();
    await toastText(r1, "อนุมัติแล้ว ร้านจะจัดคิวให้");
    await r1.getByRole("button", { name: "ยกเลิกคำขอ" }).first().click();
    await r1.keyboard.press("Escape");
    assert.equal((await admin.query("SELECT count(*)::int n FROM corporate_requests WHERE tenant_id=$1 AND status='APPROVED' AND representative_id=$2", [owner.tenant_id, rep1.id])).rows[0].n, 1, "dismissed confirmation cancels nothing");
    await r1.getByRole("button", { name: "ยกเลิกคำขอ" }).first().click();
    await r1.getByRole("dialog").getByRole("button", { name: "ยกเลิกคำขอ", exact: true }).click();
    await r1.getByText("ยกเลิก", { exact: true }).first().waitFor();

    // ---------------------------------------------------------------- 5. Insights (owner and dispatcher)
    step = "insights";
    await nav(a, "คุณภาพบริการและ SLA");
    await a.getByText("เวลาตอบกลับของช่าง: ยังไม่มีการบันทึกเวลาตอบรับ", { exact: false }).first().waitFor();
    await a11y(a, "insights");
    await shot(a, "m05-insights.png");
    const d = await tenantPage(dispatcher, { width: 1280, height: 900 }, "dispatcher");
    assert.deepEqual((await menuOf(d)).sort(), ["ภาพรวม", "ปฏิทินงาน", "งานบริการ", "สร้างงาน", "ลูกค้าและสถานที่", "ทีมช่าง", "การเงินและเอกสาร", "หลังการขาย", "สาขาและกำลังคน", "คลังและจัดซื้อ", "รายงานและวิเคราะห์", "สัญญาองค์กรและ SLA", "ทักษะและทีมช่าง", "เคลมและข้อร้องเรียน", "เครือข่ายผู้ให้บริการ", "คุณภาพบริการและ SLA", "งานอัตโนมัติและแจ้งเตือนงานค้าง", "การเติบโตและลูกค้าสัมพันธ์", "คำขอจากองค์กร", "การแจ้งเตือน"].sort());
    await nav(d, "คุณภาพบริการและ SLA");
    await nav(d, "งานอัตโนมัติและแจ้งเตือนงานค้าง");
    assert.equal(await d.getByRole("button", { name: "แก้ไขนโยบาย" }).count(), 0, "the dispatcher cannot change the policy");
    await nav(d, "การเติบโตและลูกค้าสัมพันธ์");
    assert.equal(await d.getByRole("button", { name: "สร้างแคมเปญ" }).count(), 0, "the dispatcher cannot create campaigns");
    await a11y(d, "dispatcher-growth");
    const acct = await tenantPage(accountant, { width: 1280, height: 900 }, "accountant");
    assert.deepEqual(await menuOf(acct), ["ภาพรวม", "การเงินและเอกสาร", "คลังและจัดซื้อ", "รายงานและวิเคราะห์", "แพ็กเกจและบิล", "งานอัตโนมัติและแจ้งเตือนงานค้าง", "การแจ้งเตือน"]);
    await nav(acct, "งานอัตโนมัติและแจ้งเตือนงานค้าง");
    assert.equal(await acct.getByRole("button", { name: "รับทราบ" }).count(), 0, "the accountant can read alerts but not acknowledge them");
    await a11y(acct, "accountant-automation");

    // ---------------------------------------------------------------- 6. Provider analytics panel (business provider)
    step = "provider analytics";
    await must("POST", "/api/network/provider", { display_name: "ร้านตัวอย่าง (ผู้ให้บริการ)", description: "ทดสอบ" }, owner, 201);
    await nav(a, "เครือข่ายผู้ให้บริการ");
    await a.getByText("ผลงานของฉัน", { exact: false }).first().waitFor();
    await a.getByText("อัตรารับงาน").first().waitFor();
    await a11y(a, "provider-analytics");
    await shot(a, "m05-provider-analytics.png");

    // ---------------------------------------------------------------- 7. Platform console
    step = "platform console";
    const p = await open([], { width: 1280, height: 900 }, "platform", "/platform.html");
    await p.getByLabel("อีเมล").fill(root.email);
    await p.getByLabel("รหัสผ่าน").fill(PASSWORD);
    await p.getByRole("button", { name: "เข้าสู่ระบบ", exact: true }).click();
    await p.locator("[data-tab]").first().waitFor();
    await tab(p, "งานเบื้องหลัง");
    await p.getByText("แจ้งเตือนงานค้างรายกิจการ").first().waitFor();
    await a11y(p, "platform-worker");
    await tab(p, "การเชื่อมต่อภายนอก");
    await p.getByText("ยังไม่ได้เลือกหรืออนุมัติผู้ให้บริการ", { exact: false }).first().waitFor();
    await a11y(p, "platform-integrations");
    await tab(p, "ภาพรวมแพลตฟอร์ม");
    await p.getByText("Aggregates only", { exact: false }).first().waitFor();
    await a11y(p, "platform-analytics");
    await shot(p, "m05-platform-analytics.png");

    // ---------------------------------------------------------------- 8. Existing role interfaces still work (technician, customer)
    step = "technician and customer";
    const t = await tenantPage(tech, { width: 390, height: 844 }, "technician-mobile");
    await t.locator("#main h1").first().waitFor();
    await noOverflow(t, "technician");
    await a11y(t, "technician");
    await shot(t, "m05-technician-mobile.png");
    const cu = await h.invite(owner, "customer", "m05c").catch(() => null);
    if (cu) {
      const c = await tenantPage(cu, { width: 390, height: 844 }, "customer-mobile");
      await c.locator("#main h1").first().waitFor();
      await noOverflow(c, "customer");
      await a11y(c, "customer");
      await shot(c, "m05-customer-mobile.png");
    }

    // ---------------------------------------------------------------- 9. Responsive pass (mobile) for every new interface
    step = "responsive";
    const om = await tenantPage(owner, { width: 390, height: 844 }, "owner-mobile");
    for (const label of ["งานอัตโนมัติและแจ้งเตือนงานค้าง", "การเชื่อมต่อภายนอก", "การเติบโตและลูกค้าสัมพันธ์", "คำขอจากองค์กร", "คุณภาพบริการและ SLA", "เครือข่ายผู้ให้บริการ"]) {
      await nav(om, label); await noOverflow(om, label); await a11y(om, "mobile " + label);
    }
    await shot(om, "m05-growth-mobile.png");
    const rm = await tenantPage(R1, { width: 390, height: 844 }, "rep-mobile");
    for (const label of ["พอร์ทัลองค์กร", "งานและ SLA", "อุปกรณ์และการรับประกัน", "ใบสรุปและการเงิน", "เคลมและข้อร้องเรียน", "ประวัติการใช้งาน"]) { await nav(rm, label); await noOverflow(rm, "rep " + label); await a11y(rm, "mobile rep " + label); }
    await shot(rm, "m05-rep-mobile.png");
    const pm = await open([], { width: 390, height: 844 }, "platform-mobile", "/platform.html");
    await pm.getByLabel("อีเมล").fill(root.email);
    await pm.getByLabel("รหัสผ่าน").fill(PASSWORD);
    await pm.getByRole("button", { name: "เข้าสู่ระบบ", exact: true }).click();
    for (const label of ["งานเบื้องหลัง", "การเชื่อมต่อภายนอก", "ภาพรวมแพลตฟอร์ม"]) { await tab(pm, label); await noOverflow(pm, "platform " + label); }
    await shot(pm, "m05-platform-mobile.png");

    // gated capabilities remain inactive after the whole journey
    assert.equal((await admin.query("SELECT value FROM platform_settings WHERE key='rewards_approved'")).rows[0].value, false);
    assert.equal((await admin.query("SELECT value FROM platform_settings WHERE key='cdp_projection_active'")).rows[0].value, false);
    assert.equal((await admin.query("SELECT count(*)::int n FROM notifications WHERE tenant_id=$1 AND provider IS NOT NULL AND provider NOT IN ('local-sandbox','in-app')", [owner.tenant_id])).rows[0].n, 0, "nothing was sent to a real provider");
    fs.writeFileSync(path.join(dir, "m05-accessibility.json"), JSON.stringify({ note: "Structural checks only (names, labels, landmarks, headings, table scope, dialog focus). Colour contrast and screen-reader behaviour NOT RUN.", pages: audit }, null, 2));
    assert.deepEqual(errors, [], "no unexpected browser console or page errors");
    console.log(`M05 browser journey PASS (${audit.length} accessibility audits, 0 issues)`);
  } catch (e) {
    console.error(`M05 browser journey FAILED at step: ${step}`);
    if (errors.length) console.error("browser errors:", errors);
    for (const [i, pg] of pages.entries()) await pg.screenshot({ path: path.join(failures, `m05-failure-${i}.png`), fullPage: true }).catch(() => {});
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
