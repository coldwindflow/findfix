"use strict";
// FINDFIX-M08 browser journey (real browser, real API, disposable synthetic database), desktop 1440x900 and phone 390x844:
//   - dispatcher records arrival and acceptance for a customer without an app account (staff-recorded, reviewed evidence), persisted and audited;
//   - equipment history from the customer workspace (staff) and from the customer's own app; the customer's service history;
//   - accountant records technician compensation choosing the technician from the payee list (before M08 the list was empty for accountants).
// Every dialog is audited for accessibility; page errors fail the run. Screenshots: FF_EVIDENCE_DIR or docs/evidence/m08.
const { chromium } = require("@playwright/test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs"), path = require("node:path");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { config } = require("../server/config");
const { auditPage } = require("./lib/browser-audit");
const { go } = require("./lib/nav");

const EVID = path.resolve(process.env.FF_EVIDENCE_DIR || "docs/evidence/m08");
const shot = async (page, name) => { fs.mkdirSync(EVID, { recursive: true }); await page.waitForTimeout(300); await page.screenshot({ path: path.join(EVID, name + ".png") }); };
const photo = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTioAAAAASUVORK5CYII=";
const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
const VIEW = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
async function run() {
  process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
  const origin = config().origin;
  const h = await harness();
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  const must = async (m, p, b, s, st = 201) => { const r = await h.request(m, p, b, s, { "Idempotency-Key": crypto.randomUUID() }); assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(r.data)}`); return r.data; };
  const open = async (who, viewport) => {
    const ctx = await browser.newContext({ viewport, locale: "th-TH", timezoneId: "Asia/Bangkok" });
    const [n, v] = who.cookie.split("=");
    await ctx.addCookies([{ name: n, value: v, url: origin, httpOnly: true, sameSite: "Strict" }]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(origin + "/?login"); await page.locator(".app-shell").waitFor();
    return page;
  };
  const nav = async (page, label) => { await go(page, label); await page.locator("#main h1").first().waitFor(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(250); };
  const a11y = async (page, label) => { await page.waitForTimeout(300); const r = await auditPage(page); assert.deepEqual(r.out, [], `accessibility issues on ${label}`); };
  try {
    const owner = await h.register("m08b");
    await must("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await must("POST", "/api/services", { name: "ล้างแอร์ผนัง", price_satang: 60000, first_min: 60, additional_min: 30 }, owner);
    await must("PUT", `/api/warranty-policies/${svc.id}`, { period_days: 90, coverage: "รับประกันงานล้าง 90 วัน" }, owner, 200);
    const branch = await must("POST", "/api/branches", { name: "สาขาหลัก", address: "Synthetic" }, owner);
    const tech = await h.invite(owner, "technician", "m08bt");
    await must("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
    const dispatcher = await h.invite(owner, "dispatcher", "m08bd");
    const accountant = await h.invite(owner, "accountant", "m08ba");
    const appUser = await h.invite(owner, "customer", "m08bc");
    const walk = await must("POST", "/api/customers", { name: "คุณโทรจอง", phone: "0812345678" }, dispatcher);
    const wsite = await must("POST", "/api/sites", { name: "บ้าน", address: "99 ถนนสมมติ", customer_id: walk.id }, dispatcher);
    const wasset = await must("POST", "/api/assets", { site_id: wsite.id, name: "แอร์ห้องนั่งเล่น", serial: "SYN-W1" }, dispatcher);
    const app = await must("POST", "/api/customers", { user_id: appUser.user_id, name: "คุณใช้แอป" }, owner);
    const asite = await must("POST", "/api/sites", { name: "คอนโด", address: "1 ถนนสมมติ", customer_id: app.id }, owner);
    const aasset = await must("POST", "/api/assets", { site_id: asite.id, name: "แอร์ห้องนอน", serial: "SYN-A1" }, owner);

    const book = async (session, customer, site, asset, minute, extra = {}) => {
      const offset = 1, items = [{ service_id: svc.id, quantity: 1, asset_id: asset.id }];
      const q = await must("POST", "/api/availability", { date: day(offset), items }, owner);
      return must("POST", "/api/jobs", { date: day(offset), minute, site_id: site.id, items, quote_fingerprint: q.quote_fingerprint, ...(customer ? { customer_id: customer.id, technician_id: tech.user_id } : {}), ...extra }, session);
    };
    const step = (job, action, s) => must("POST", `/api/jobs/${job.id}/transition`, { action }, s);
    h.setTime(new Date(`${day(1)}T00:30:00+07:00`)); // bookings are made before that working day starts, whatever the real clock says
    // Walk-in job: technician on the way (domain time = appointment, so travel is allowed).
    const job = await book(dispatcher, walk, wsite, wasset, 600);
    await step(job, "accept_assignment", tech);
    h.setTime(job.start_at);
    await step(job, "travel", tech);
    // App customer: one finished job so history and warranty are populated.
    const own = await book(appUser, null, asite, aasset, 780);
    await step(own, "accept_assignment", tech);
    h.setTime(own.start_at);
    await step(own, "travel", tech); await step(own, "acknowledge_arrival", appUser); await step(own, "checkin", tech);
    await must("POST", `/api/jobs/${own.id}/evidence`, { note: "เสร็จ", checklist: { safety: true, service: true, cleanup: true }, photo_base64: photo }, tech);
    await step(own, "complete", tech); await step(own, "approve", appUser);
    h.setTime(job.start_at);

    const openJobFromCustomer = async (p, viewport) => {
      await nav(p, "ลูกค้าและสถานที่");
      await p.getByText("คุณโทรจอง").first().click();
      await p.getByRole("tab", { name: /ประวัติงาน/ }).click();
      await p.locator("#main .agenda li").first().click();
      const d = p.getByRole("dialog"); await d.waitFor();
      return d;
    };
    // ---- desktop: staff-recorded arrival
    {
      const p = await open(dispatcher, VIEW.desktop);
      const d = await openJobFromCustomer(p);
      await d.getByRole("button", { name: "บันทึกการยืนยันช่างถึงหน้างาน (แทนลูกค้า)" }).click();
      const f = p.getByRole("dialog").filter({ hasText: "หลักฐานที่ตรวจสอบแล้ว" }); await f.waitFor();
      await a11y(p, "desktop/record arrival dialog"); await shot(p, "record-arrival-desktop");
      await f.getByRole("button", { name: "บันทึกการยืนยันช่างถึงหน้างาน" }).click();
      await f.getByText(/กรุณา|ระบุ/).first().waitFor({ timeout: 4000 }).catch(() => {});
      assert.equal((await must("GET", `/api/jobs/${job.id}`, undefined, owner, 200)).arrival_acknowledged_at, null, "an empty note records nothing");
      await f.getByLabel(/หลักฐานที่ตรวจสอบแล้ว/).fill("โทรยืนยันกับลูกค้า 10:02 ลูกค้ารับทราบราคา 600 บาท");
      await f.getByRole("button", { name: "บันทึกการยืนยันช่างถึงหน้างาน" }).click();
      await p.getByText("เจ้าหน้าที่บันทึกแทนลูกค้า").first().waitFor();
      const after = await must("GET", `/api/jobs/${job.id}`, undefined, owner, 200);
      assert.deepEqual([after.arrival_ack_method, after.arrival_acknowledged_by], ["STAFF_RECORDED", dispatcher.user_id]);
      await shot(p, "record-arrival-done-desktop");
      await p.context().close();
    }
    // technician works through the API
    await step(job, "checkin", tech);
    await must("POST", `/api/jobs/${job.id}/evidence`, { note: "ล้างเสร็จ", checklist: { safety: true, service: true, cleanup: true }, photo_base64: photo }, tech);
    await step(job, "complete", tech);
    h.setTime(null);
    // ---- phone: staff-recorded acceptance
    {
      const p = await open(dispatcher, VIEW.phone);
      const d = await openJobFromCustomer(p);
      await d.getByRole("button", { name: "บันทึกการตรวจรับงาน (แทนลูกค้า)" }).click();
      const f = p.getByRole("dialog").filter({ hasText: "หลักฐานที่ตรวจสอบแล้ว" }); await f.waitFor();
      await a11y(p, "phone/record acceptance dialog"); await shot(p, "record-acceptance-phone");
      await f.getByLabel(/หลักฐานที่ตรวจสอบแล้ว/).fill("ลูกค้าตรวจงานกับช่างและเซ็นใบงานกระดาษ เลขที่ 0042");
      await f.getByRole("button", { name: "บันทึกการตรวจรับงาน" }).click();
      await f.waitFor({ state: "hidden", timeout: 8000 }).catch(async () => { throw new Error("acceptance dialog stayed open: " + (await f.innerText()).replace(/\s+/g, " ").slice(0, 300)); });
      await p.getByRole("dialog").getByText("เจ้าหน้าที่บันทึกแทนลูกค้า").nth(1).waitFor();
      const after = await must("GET", `/api/jobs/${job.id}`, undefined, owner, 200);
      assert.deepEqual([after.state, after.acceptance_method], ["ACCEPTED", "STAFF_RECORDED"]);
      assert.equal((await must("GET", "/api/warranties", undefined, owner, 200)).filter((w) => w.job_id === job.id).length, 1, "warranty issued");
      await shot(p, "record-acceptance-done-phone");
      await p.context().close();
    }
    // ---- staff equipment history (both sizes)
    for (const [name, viewport] of Object.entries(VIEW)) {
      const p = await open(dispatcher, viewport);
      await nav(p, "ลูกค้าและสถานที่");
      await p.getByText("คุณโทรจอง").first().click();
      await p.getByRole("tab", { name: /สถานที่และอุปกรณ์/ }).click();
      await p.getByRole("button", { name: /แอร์ห้องนั่งเล่น/ }).click();
      const d = p.getByRole("dialog").filter({ hasText: "ประวัติอุปกรณ์" }); await d.waitFor();
      await d.getByText("งานบริการ (1)").waitFor();
      await d.getByText("ยังคุ้มครอง").first().waitFor();
      await a11y(p, `${name}/asset history`); await shot(p, `asset-history-staff-${name}`);
      await p.context().close();
    }
    // ---- customer app: service history and own equipment history
    for (const [name, viewport] of Object.entries(VIEW)) {
      const p = await open(appUser, viewport);
      await nav(p, "ข้อมูลและสถานที่");
      await p.getByRole("heading", { name: "ประวัติบริการของคุณ" }).waitFor();
      await p.locator("[data-my-history]").getByText("ลูกค้ายืนยันแล้ว").first().waitFor();
      await p.locator("[data-my-history]").scrollIntoViewIfNeeded();
      await a11y(p, `${name}/customer history`); await shot(p, `customer-history-${name}`);
      await p.getByRole("button", { name: "ประวัติอุปกรณ์" }).first().click();
      const d = p.getByRole("dialog").filter({ hasText: "ประวัติอุปกรณ์" }); await d.waitFor();
      await d.getByText("งานบริการ (1)").waitFor();
      await a11y(p, `${name}/customer asset history`); await shot(p, `asset-history-customer-${name}`);
      await p.context().close();
    }
    // ---- accountant compensation: technician selectable from the payee list
    for (const [name, viewport] of Object.entries(VIEW)) {
      const p = await open(accountant, viewport);
      await nav(p, "การเงินและเอกสาร");
      await p.getByRole("tab", { name: "ค่าตอบแทนช่าง" }).click();
      await p.getByRole("button", { name: "＋ บันทึกค่าตอบแทน" }).click();
      const d = p.getByRole("dialog"); await d.waitFor();
      assert.equal(await d.getByLabel("ช่าง").locator("option").count(), 1, "the accountant sees the tenant's technician");
      await a11y(p, `${name}/accountant compensation`); await shot(p, `accountant-compensation-${name}`);
      await d.getByLabel("ฐานการคิด").selectOption("PER_JOB");
      await d.getByLabel("จำนวนเงิน (บาท)").fill(name === "desktop" ? "300" : "200");
      await d.getByRole("button", { name: "บันทึก", exact: true }).click();
      await d.waitFor({ state: "hidden" });
      await p.context().close();
    }
    const recs = await must("GET", "/api/compensation-records", undefined, accountant, 200);
    assert.deepEqual(recs.map((r) => [r.technician_id, r.amount_satang]).sort(), [[tech.user_id, 20000], [tech.user_id, 30000]]);
  } finally { h.setTime(null); await browser.close(); await h.close(); }
  assert.deepEqual(errors, [], "no page errors");
  console.log("M08 browser journey PASS (staff-recorded arrival/acceptance, equipment and customer history, accountant compensation; desktop and phone)");
}
withTestDatabase(run).catch((e) => { console.error(e); process.exit(1); });
