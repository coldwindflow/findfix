"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { chromium } = require("@playwright/test");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { go } = require("./lib/nav");

withTestDatabase(async () => {
  const h = await harness({ mode: "staging", publicBeta: true, syntheticOnly: true, betaSignup: "synthetic", betaMaxDbMb: 2048 });
  const browser = await chromium.launch(), origin = process.env.APP_ORIGIN;
  const output = process.env.FF_EVIDENCE_DIR || path.resolve(".local/sys02-final");
  fs.mkdirSync(output, { recursive: true });
  const must = async (who, method, url, body, status = 200) => {
    const r = await h.request(method, url, body, who, { "Idempotency-Key": randomUUID() });
    assert.equal(r.status, status, url + " " + (r.data.error || ""));
    return r.data;
  };
  try {
    for (const width of [390, 1440]) {
      const owner = await h.register("final-browser-" + width);
      const get = p => must(owner, "GET", "/api" + p);
      const put = (p, b) => must(owner, "PUT", "/api" + p, b);
      const post = (p, b) => must(owner, "POST", "/api" + p, b, 201);
      const release = await get("/public/release");
      assert.deepEqual([release.channel, release.signup_open, release.test_data_only], ["public-beta", true, true]);
      const profile = await get("/business-profile");
      await put("/business-profile", { name: profile.name, version: profile.version, timezone: profile.timezone, email: "fixture@example.test" });
      await put("/service-areas", { areas: [
        { area_code: "1001", active: true }, { area_code: "1002", active: false },
        { area_code: "1003", active: false }, { area_code: "1206", active: false },
      ] });
      const service = await post("/services", { name: "บริการทดสอบ", price_satang: 50000, first_min: 60, additional_min: 30 });
      const ctx = await browser.newContext({ viewport: { width, height: 900 } });
      await ctx.addCookies([{ name: "ff_session", value: owner.cookie.split("=")[1], url: origin }]);
      const page = await ctx.newPage();
      await page.goto(origin + "/?login");
      const guide = page.locator(".setup-guide");
      // SYS02-PX-CLOSURE: the guide shows only the next step by default; a person opens the six-step list to reach any step.
      const openSteps = async () => { const t = guide.locator(".setup-toggle"); await t.waitFor(); if (await t.getAttribute("aria-expanded") === "false") await t.click(); };
      const selected = async (target, label) =>
        target.getByRole("tab", { name: label, exact: true, selected: true }).waitFor();
      const step = async label => { await openSteps(); await guide.getByRole("button", { name: "เปิด" + label, exact: true }).click(); };
      const dashboard = () => go(page, "ภาพรวม");
      const settings = target => go(target, "ตั้งค่ากิจการ");
      const shot = (name) => page.screenshot({ path: path.join(output, name + "-" + width + ".png") });

      await settings(page);
      await page.getByRole("tab", { name: "พื้นที่ให้บริการ", exact: true }).click();
      await dashboard();
      await step("ข้อมูลกิจการ");
      await selected(page, "ข้อมูลกิจการ");
      await page.getByRole("tab", { name: "จัดการข้อมูล", exact: true }).click();
      await dashboard();
      await settings(page);
      await selected(page, "จัดการข้อมูล");
      await dashboard();
      await step("ข้อมูลกิจการ");
      await selected(page, "ข้อมูลกิจการ");
      await shot("explicit-profile");
      await dashboard();
      await step("พื้นที่ให้บริการ");
      await selected(page, "พื้นที่ให้บริการ");
      await go(page, "หน้าร้านของฉัน");
      await page.getByRole("tab", { name: "โดเมน", exact: true }).click();
      await dashboard();
      await step("ตรวจหน้าร้านและเปิดรับจอง");
      await selected(page, "หน้าร้านออนไลน์");
      const urlPage = await ctx.newPage();
      await urlPage.goto(origin + "/?section=areas");
      await settings(urlPage);
      await selected(urlPage, "พื้นที่ให้บริการ");
      await urlPage.evaluate(() => history.replaceState(null, "", "/?section=invalid"));
      await go(urlPage, "ภาพรวม");
      await settings(urlPage);
      await selected(urlPage, "พื้นที่ให้บริการ");
      await urlPage.goto(origin + "/?section=invalid");
      await settings(urlPage);
      await selected(urlPage, "ข้อมูลกิจการ");
      await urlPage.close();

      await dashboard();
      await step("วันและเวลาทำงาน");
      await page.getByLabel("รูปแบบเวลา").selectOption("ranges");
      await page.getByLabel("เวลาปกติ เริ่ม 1").fill("09:00");
      await page.getByLabel("เวลาปกติ สิ้นสุด 1").fill("17:00");
      const preview = page.getByRole("button", { name: "ตรวจคิวและงานที่ได้รับผลกระทบ" });
      const save = page.getByRole("button", { name: "บันทึกนโยบายที่ตรวจแล้ว" });
      await preview.click();
      await save.click();
      await page.getByText("บันทึกเวลาทำการแล้ว", { exact: true }).waitFor();
      await page.reload();
      await page.locator("#main[data-view=hours]").waitFor();
      assert.equal(await page.getByLabel("เวลาปกติ สิ้นสุด 1").inputValue(), "17:00");
      await preview.click();
      await save.waitFor();
      const current = await get("/scheduling-policy");
      const draft = { version: current.version, policy: current.policy };
      const otherPreview = await post("/scheduling-policy/preview", draft);
      await post("/scheduling-policy/save", { ...draft, receipt: otherPreview.receipt });
      await save.click();
      const warning = page.getByText(/บันทึกเวลาทำการไม่สำเร็จ คำขอนี้ไม่ได้เปลี่ยนข้อมูล โหลดหน้าใหม่/);
      await warning.waitFor();
      assert.ok(await warning.evaluate(node => node.previousElementSibling?.textContent.includes("บันทึกนโยบาย")));
      assert.equal(await page.getByText("บันทึกเวลาทำการแล้ว", { exact: true }).count(), 0);
      await shot("hours-save-conflict");

      const tech = await h.invite(owner, "technician", "final-tech-" + width);
      await post("/technicians", { user_id: tech.user_id, employment_type: "company", visible: true,
        work_start: 540, work_end: 1020, work_days: [1], max_jobs: 4, service_ids: [service.id], service_zones: ["D1002"] });
      assert.deepEqual((await get("/technicians")).map(row => row.id), [tech.user_id]);
      await put("/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true });
      await put("/storefront/services/" + service.id, { visible: true, description: "", sort_order: 0 });
      await must(owner, "PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: false });
      await dashboard();
      await guide.locator('.setup-count[aria-label="ตั้งค่าแล้ว 6 จาก 6 ขั้นตอน"]').waitFor();
      await shot("onboarding-6-of-6");
      await put("/storefront/settings", { enabled: true, signup_enabled: false, show_prices: true });
      await page.reload();
      await guide.locator('.setup-count[aria-label="ตั้งค่าแล้ว 5 จาก 6 ขั้นตอน"]').waitFor();

      await step("พื้นที่ให้บริการ");
      await page.getByText("เพิ่มหลายพื้นที่พร้อมกัน", { exact: true }).click();
      await page.getByRole("button", { name: "เลือกทั้งกลุ่ม", exact: true }).click();
      await page.getByText("เลือก 50 เขตหรืออำเภอ", { exact: true }).waitFor();
      const review = page.getByRole("button", { name: "ตรวจรายการพื้นที่ที่เลือก", exact: true });
      const dialog = page.getByRole("dialog");
      const confirm = dialog.getByRole("button", { name: "ยืนยันเพิ่มพื้นที่", exact: true });
      const pending = dialog.locator('[data-bulk-group="reopen"]');
      let writes = 0;
      page.on("request", r => { if (r.method() === "PUT" && r.url().endsWith("/api/service-areas")) writes++; });
      await review.click();
      await dialog.getByText("เพิ่มพื้นที่ใหม่ 47 เขตหรืออำเภอ").waitFor();
      await dialog.getByText("เปิดรับงานอยู่แล้ว 1 เขตหรืออำเภอ").waitFor();
      await pending.getByText("เปิดพื้นที่ที่เคยปิดกลับ 2 เขตหรืออำเภอ").waitFor();
      await shot("bulk-before-confirm");
      await dialog.getByRole("button", { name: "ยกเลิก", exact: true }).click();
      assert.equal(writes, 0);
      assert.equal((await get("/service-areas")).length, 4);

      await review.click();
      await pending.getByText("เปิดพื้นที่ที่เคยปิดกลับ 2 เขตหรืออำเภอ").waitFor();
      await put("/service-areas", { mode: "merge", areas: [{ area_code: "1001", active: false }] });
      await confirm.click();
      await page.getByText("พื้นที่ให้บริการเปลี่ยนหลังตรวจรายการ กรุณาตรวจรายการใหม่ก่อนยืนยัน").first().waitFor();
      assert.equal((await get("/service-areas")).length, 4, "conflict is atomic");
      assert.equal((await get("/service-areas")).find(row => row.area_code === "1001").active, false);
      await review.click();
      await pending.getByText("เปิดพื้นที่ที่เคยปิดกลับ 3 เขตหรืออำเภอ").waitFor();
      await pending.getByRole("checkbox", { name: /ดุสิต/ }).uncheck();
      await pending.getByRole("checkbox", { name: /พระนคร/ }).uncheck();
      await pending.getByText("เปิดพื้นที่ที่เคยปิดกลับ 1 เขตหรืออำเภอ").waitFor();
      const [savedAreas] = await Promise.all([
        page.waitForResponse(r => r.request().method() === "PUT" && r.url().endsWith("/api/service-areas")),
        confirm.click(),
      ]);
      assert.equal(savedAreas.status(), 200, JSON.stringify(await savedAreas.json()));
      await page.getByText("บันทึกพื้นที่ให้บริการแล้ว", { exact: true }).waitFor();
      assert.equal(writes, 2, "one request per confirmed attempt including one conflict");
      await page.reload();
      await selected(page, "พื้นที่ให้บริการ");
      await page.locator("details.area-removed > summary").click(); // PX-V2: removed areas fold under their count
      await page.locator('[data-area="1002"].is-off').waitFor();
      const rows = await get("/service-areas");
      assert.equal(rows.filter(r => r.active).length, 48);
      for (const code of ["1001", "1002", "1206"]) assert.equal(rows.find(r => r.area_code === code).active, false);
      assert.deepEqual((await get("/technicians")).find(t => t.id === tech.user_id).service_zones, ["D1002"]);
      await ctx.close();
    }
    console.log("PASS synthetic Beta public mode: explicit tabs and URL fallback, hours save/reload/error, one technician and guide 6/6→5/6, reviewed area merge and concurrent rollback; 390/1440");
  } finally { await browser.close(); await h.close(); }
}).catch(e => { console.error(e.stack); process.exitCode = 1; });
