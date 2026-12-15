"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { chromium, expect } = require("@playwright/test");
const { withTestDatabase } = require("./test-database");
const { harness } = require("../test/integration/helpers");
const { config } = require("../server/config");
const nav = require("./lib/nav");

const day = (n) => new Date(Date.now() + n * 86400000 + 7 * 3600000).toISOString().slice(0, 10);
const dayAtShop = (v) => new Date(v.start_at).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });

async function run() {
  const h = await harness({ publicBeta: true, syntheticOnly: true, betaSignup: "synthetic" });
  const origin = config().origin;
  const browser = await chromium.launch();
  const errors = [];
  const evidence = process.env.FF_EVIDENCE_DIR;
  if (evidence) fs.mkdirSync(evidence, { recursive: true });
  async function shot(page, name) {
    if (evidence) await page.screenshot({ path: path.join(evidence, name), fullPage: true });
  }
  const call = async (method, route, body, session, status = 201) => {
    const response = await h.request(method, route, body, session, { "Idempotency-Key": randomUUID() });
    assert.equal(response.status, status, JSON.stringify(response.data));
    return response.data;
  };
  async function visitAs(user, width) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, locale: "th-TH" });
    await context.addCookies([{ name: "ff_session", value: user.cookie.split("=")[1].split(";")[0], url: origin, httpOnly: true, sameSite: "Strict" }]);
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(origin + "/?login");
    return page;
  }
  async function openSeries(page, id) {
    await nav.go(page, "งานบริการ");
    await page.locator(`[data-job="${id}"]`).getByRole("button", { name: "ดูงาน" }).click();
    await page.getByRole("button", { name: "ดูและจัดการชุดนัด" }).click();
    const dialog = page.getByRole("dialog", { name: "จัดการชุดนัด" });
    await expect(dialog.locator("[data-series-visits]")).toBeVisible();
    return dialog;
  }
  async function noOverflow(page) {
    assert.ok(await page.evaluate(() => {
      const dialog = document.querySelector("dialog[open]");
      return document.documentElement.scrollWidth <= innerWidth + 1 && (!dialog || dialog.scrollWidth <= dialog.clientWidth + 1);
    }));
  }
  try {
    const owner = await h.register("series-browser");
    const tech = await h.invite(owner, "technician", "series-browser-tech");
    const secondTech = await h.invite(owner, "technician", "series-browser-tech-two");
    const customer = await h.invite(owner, "customer", "series-browser-customer");
    await call("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: false }, owner, 200);
    const service = await call("POST", "/api/services", { name: "Synthetic clean", price_satang: 60000, first_min: 60, additional_min: 30 }, owner);
    const inspection = await call("POST", "/api/services", { name: "Synthetic inspection", price_satang: 85000, first_min: 75, additional_min: 45 }, owner);
    await call("PUT", `/api/services/${inspection.id}/requirements`, { attributes: [
      { key: "access_note", label: "Synthetic access condition", kind: "TEXT", required: true },
    ] }, owner, 200);
    const branch = await call("POST", "/api/branches", { name: "Synthetic branch", address: "Synthetic" }, owner);
    await call("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1080,
      work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [service.id] }, owner);
    await call("POST", "/api/technicians", { user_id: secondTech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1080,
      work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [inspection.id] }, owner);
    const cleaning = await call("POST", "/api/teams", { name: "Synthetic cleaning team", lead_technician_id: tech.user_id, branch_id: branch.id }, owner);
    const inspections = await call("POST", "/api/teams", { name: "Synthetic inspection team", lead_technician_id: secondTech.user_id, branch_id: branch.id }, owner);
    const profile = await call("POST", "/api/customer-profile", { name: "Synthetic customer" }, customer);
    const site = await call("POST", "/api/sites", { name: "Synthetic site", address: "Synthetic" }, customer);
    const rejected = await h.request("POST", "/api/booking-series", { site_id: site.id, intake_note: "contact@invalid.test" }, customer);
    assert.equal(rejected.status, 403);
    assert.equal(rejected.data.error, "REAL_DATA_NOT_APPROVED");
    const invalidQuote = await h.request("POST", "/api/booking-series", { site_id: site.id, kind: "MULTI_VISIT",
      items: [{ service_id: service.id, quantity: 1 }], visits: [6, 13].map((n) => ({ date: day(n), minute: 600, quote_fingerprint: "abcdef0123456789".repeat(4) })),
    }, customer, { "Idempotency-Key": randomUUID() });
    assert.equal(invalidQuote.status, 409);
    assert.equal(invalidQuote.data.error, "QUOTE_CHANGED");

    const phone = await visitAs(customer, 390);
    await nav.go(phone, "จองบริการ");
    await phone.getByRole("button", { name: "ถัดไป: เลือกเวลา" }).click();
    await phone.getByRole("button", { name: "นัดหลายครั้ง / นัดประจำ" }).click();
    const book = phone.getByRole("dialog", { name: "จองหลายครั้ง / นัดประจำ" });
    await expect(book.getByRole("group", { name: "นัดที่ 1" })).toBeVisible();
    await book.getByLabel("รูปแบบการนัด").selectOption("RECURRING");
    await expect(book.locator('option[value="MULTI_DAY_PROJECT"]')).toBeDisabled();
    await expect(book.getByLabel("ทีมรับผิดชอบ")).toHaveCount(0);
    await book.getByLabel("วันนัดแรก").fill(day(6));
    await book.getByLabel("เวลานัดประจำ").fill("01:00");
    await book.getByLabel("จำนวนครั้ง").fill("2");
    await book.getByRole("button", { name: "ตรวจคิวทั้งชุด" }).click();
    await expect(book.getByRole("alert")).toContainText("ไม่มีคิวว่าง");
    await expect(book.getByRole("button", { name: "ส่งคำขอทั้งชุด" })).toHaveCount(0);
    await book.getByLabel("เวลานัดประจำ").fill("10:00");
    await book.getByRole("button", { name: "กำหนดวัน เวลา และบริการรายรอบ" }).click();
    const secondRound = book.getByRole("group", { name: "รอบที่ 2", exact: true });
    await secondRound.getByLabel("บริการ", { exact: true }).selectOption(inspection.id);
    await secondRound.getByLabel("Synthetic access condition", { exact: false }).fill("Synthetic recurring access");
    await book.getByRole("button", { name: "ตรวจคิวทั้งชุด" }).click();
    const submit = book.getByRole("button", { name: "ส่งคำขอทั้งชุด" });
    await expect(submit).toBeVisible();
    await noOverflow(phone);
    await shot(phone, "recurring-preview-390.png");
    const created = phone.waitForResponse((r) => r.url().endsWith("/api/booking-series") && r.request().method() === "POST");
    await submit.click();
    const response = await created;
    assert.equal(response.status(), 201, await response.text());
    const series = await response.json();
    assert.deepEqual(series.visits.map(dayAtShop), [day(6), day(13)]);
    assert.deepEqual(series.visits.map((v) => [v.duration_min, v.price_satang]), [[60, 60000], [75, 85000]]);
    await phone.getByRole("button", { name: "ดูและจัดการชุดนัด" }).click();
    await expect(phone.locator("[data-series-visit][data-state=REQUESTED]")).toHaveCount(2);
    await expect(phone.getByRole("button", { name: "ยืนยันนัดที่รอทั้งหมด" })).toHaveCount(0);

    const desktop = await visitAs(owner, 1440);
    const management = await openSeries(desktop, series.visits[0].id);
    await management.getByRole("button", { name: "ยืนยันนัดที่รอทั้งหมด" }).click();
    await expect(management.locator("[data-series-visit][data-state=CONFIRMED]")).toHaveCount(2);
    await management.getByLabel("เลื่อนกี่วัน", { exact: false }).fill("2");
    await management.getByLabel("เลื่อนเวลาเพิ่มกี่นาที", { exact: false }).fill("60");
    await management.getByLabel("เหตุผลที่เสนอเลื่อน").fill("Synthetic schedule change");
    await management.getByRole("button", { name: "เสนอเลื่อนทั้งชุด" }).click();
    await expect(management.locator("[data-series-proposal]")).toBeVisible();
    await noOverflow(desktop);
    await shot(desktop, "series-management-1440.png");

    await phone.reload();
    const decision = await openSeries(phone, series.visits[0].id);
    await expect(decision.locator("[data-series-proposal]")).toBeVisible();
    await shot(phone, "series-decision-390.png");
    await decision.getByLabel("การตัดสินใจ").selectOption("accept");
    await decision.getByRole("button", { name: "ยืนยันการตัดสินใจ" }).click();
    await expect(decision.locator("[data-series-proposal]")).toHaveCount(0);
    const result = await call("GET", `/api/booking-series/${series.id}`, undefined, customer, 200);
    assert.deepEqual(result.visits.map(dayAtShop), [day(8), day(15)]);
    assert.ok(result.visits.every((v) =>
      new Date(v.start_at).toLocaleTimeString("en-GB", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit" }) === "11:00"));
    await decision.getByLabel("เหตุผลที่ยกเลิกชุดนัด").fill("Synthetic cancellation");
    await decision.getByRole("button", { name: "ยืนยันยกเลิกนัดที่เหลือ" }).click();
    await expect(decision.locator("[data-series-visit][data-state=CANCELLED]")).toHaveCount(2);

    await desktop.keyboard.press("Escape");
    await nav.go(desktop, "สร้างงาน");
    await desktop.getByRole("button", { name: "ถัดไป: เลือกเวลา" }).click();
    await desktop.getByRole("button", { name: "นัดหลายครั้ง / นัดประจำ" }).click();
    const multi = desktop.getByRole("dialog", { name: "จองหลายครั้ง / นัดประจำ" });
    await multi.getByRole("button", { name: "เพิ่มนัด", exact: true }).click();
    await multi.getByRole("group", { name: "นัดที่ 2" }).getByRole("button", { name: "ลบนัดนี้" }).click();
    for (const [index, offset] of [20, 22].entries()) {
      const visit = multi.getByRole("group", { name: `นัดที่ ${index + 1}`, exact: true });
      await visit.getByLabel("วันที่").fill(day(offset));
      await visit.getByLabel("เวลา").fill(index === 0 ? "09:00" : "14:00");
      await visit.getByLabel("ทีมรับผิดชอบ").selectOption(index === 0 ? cleaning.id : inspections.id);
      if (index === 1) {
        await visit.getByLabel("บริการ", { exact: true }).selectOption(inspection.id);
        await visit.getByLabel("จำนวน", { exact: true }).fill("2");
        await visit.getByLabel("Synthetic access condition", { exact: false }).fill("Synthetic staff access");
      }
    }
    await multi.getByLabel("ตกลงงานกับลูกค้าผ่าน").selectOption("PHONE");
    await multi.getByLabel("บันทึกหลักฐานการนัด", { exact: false }).fill("Synthetic phone agreement");
    await multi.getByRole("button", { name: "ตรวจคิวทั้งชุด" }).click();
    await expect(multi.getByText("รวมค่าบริการรายนัด ฿2,300.00")).toBeVisible();
    await shot(desktop, "per-visit-team-pricing-1440.png");
    const saved = desktop.waitForResponse((r) => r.url().endsWith("/api/booking-series") && r.request().method() === "POST");
    await multi.getByRole("button", { name: "บันทึกชุดนัด" }).click();
    const recorded = await saved;
    assert.equal(recorded.status(), 201, await recorded.text());
    const recordedSeries = await recorded.json();
    assert.deepEqual(recordedSeries.visits.map((v) => [dayAtShop(v), v.state]), [[day(20), "CONFIRMED"], [day(22), "CONFIRMED"]]);
    assert.deepEqual(recordedSeries.visits.map((v) => [v.duration_min, v.price_satang, v.team.id]), [
      [60, 60000, cleaning.id], [120, 170000, inspections.id],
    ]);
    const first = await call("GET", `/api/jobs/${recordedSeries.visits[0].id}`, undefined, owner, 200);
    assert.equal(first.intake_channel, "PHONE");
    assert.equal(first.intake_note, "Synthetic phone agreement");
    assert.deepEqual(errors, []);
    assert.equal(first.technician_id, tech.user_id);
    const second = await call("GET", `/api/jobs/${recordedSeries.visits[1].id}`, undefined, owner, 200);
    assert.equal(second.technician_id, secondTech.user_id);
    assert.equal(second.booking_requirements.lines[0].attributes[0].value, "Synthetic staff access");
    const agreement = await call("POST", "/api/quotations", { customer_id: profile.id, lines: [{ description: "Synthetic project", qty: 1, unit_satang: 99025 }] }, owner);
    await call("POST", "/api/documents/" + agreement.id + "/decision", { decision: "APPROVED" }, customer);
    await desktop.reload();
    await nav.go(desktop, "สร้างงาน");
    await desktop.getByRole("button", { name: "ถัดไป: เลือกเวลา" }).click();
    await desktop.getByRole("button", { name: "นัดหลายครั้ง / นัดประจำ" }).click();
    await multi.getByLabel("รูปแบบการนัด").selectOption("MULTI_DAY_PROJECT");
    await multi.getByLabel("ใบเสนอราคาที่อนุมัติแล้ว").selectOption(agreement.id);
    for (const [index, offset] of [25, 26].entries()) {
      const visit = multi.getByRole("group", { name: `นัดที่ ${index + 1}`, exact: true });
      await visit.getByLabel("วันที่").fill(day(offset));
      await visit.getByLabel("เวลา").fill("10:00");
    }
    await multi.getByRole("button", { name: "ตรวจคิวทั้งชุด" }).click();
    await expect(multi.getByText(/รวมทั้งโครงการ ฿990\.25/)).toBeVisible();
    await noOverflow(desktop);
    await shot(desktop, "project-1440.png");
    const submitting = desktop.waitForResponse(r => r.url().endsWith("/api/booking-series") && r.request().method() === "POST");
    await multi.getByRole("button", { name: "บันทึกชุดนัด" }).click();
    const res = await submitting;
    assert.equal(res.status(), 201, await res.text());
    const project = await res.json();
    assert.deepEqual([project.billing_basis, project.scheduled_price_satang], ["PROJECT", 99025]);
    await phone.reload();
    const projectDetail = await openSeries(phone, project.visits[0].id);
    await expect(projectDetail.getByText(/ราคาเดียวทั้งโครงการ ฿990\.25/)).toBeVisible();
    await noOverflow(phone);
    await shot(phone, "project-390.png");
    assert.deepEqual(errors, []);
    console.log("PASS 390px / 1440px: recurring requests, per-visit services, teams and totals, confirmation, reschedule consent, cancellation");
  } finally {
    await browser.close();
    await h.close();
  }
}

withTestDatabase(run).catch((error) => { console.error(error); process.exitCode = 1; });
