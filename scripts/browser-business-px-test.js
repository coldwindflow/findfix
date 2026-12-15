"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("@playwright/test");
const { Client } = require("pg");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { buildFixtures } = require("./lib/px-fixtures");

withTestDatabase(async () => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const browser = await chromium.launch();
  const origin = process.env.APP_ORIGIN;
  const errors = [], evidence = process.env.FF_EVIDENCE_DIR;
  if (evidence) fs.mkdirSync(evidence, { recursive: true });
  const shot = async (page, label) => {
    if (evidence) await page.screenshot({ path: path.join(evidence, label + ".png"), animations: "disabled" });
  };
  const open = async (who, width, height, route = "") => {
    const context = await browser.newContext({ viewport: { width, height }, locale: "th-TH", timezoneId: "Asia/Bangkok" });
    await context.addCookies([{ name: "ff_session", value: who.cookie.split("=")[1], url: origin }]);
    const page = await context.newPage();
    page.on("pageerror", e => errors.push(e.message));
    page.on("response", r => { if (r.status() >= 400 && /\.(css|js|svg)$/.test(new URL(r.url()).pathname)) errors.push(r.status() + " " + r.url()); });
    await page.goto(origin + "/?login" + route);
    await page.locator("nav[data-plan-access=ok]").waitFor();
    return { page, context };
  };
  const click = (page, name, scope = page) => scope.getByRole("button", { name, exact: true }).click();
  const noOverflow = async page => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, page.url());
  const estimate = async (page, width) => {
    const writes = [];
    const watch = request => { if (!["GET", "HEAD"].includes(request.method())) writes.push(request.method()); };
    page.on("request", watch);
    await click(page, "คำนวณราคา");
    const dialog = page.getByRole("dialog", { name: "คำนวณราคาและจุดคุ้มทุน" });
    const fill = (key, value) => dialog.locator(`input[name=${key}]`).fill(value);
    const amount = key => dialog.locator(`[data-estimate=${key}]`).innerText();
    assert.equal(await dialog.locator("[data-estimate]").count(), 0);
    await fill("price", "850.50");
    await fill("cost", "350.50");
    await fill("jobs", "30");
    await fill("fixed", "7500.01");
    await fill("goal", "10000");
    assert.match(await amount("total"), /18,015\.01/);
    assert.match(await amount("profit"), /7,499\.99/);
    assert.match(await amount("target"), /933\.84/);
    assert.equal(await amount("threshold"), "16 งาน/เดือน");
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
    await shot(page, "calculator-" + width);
    await fill("price", "350.50");
    assert.equal(await amount("threshold"), "ไม่คุ้มทุนที่ราคานี้");
    assert.match(await amount("loss"), /-.*7,500\.01/);
    await fill("fixed", "0");
    assert.equal(await amount("threshold"), "เท่าทุนทุกงาน");
    await fill("price", "350.51");
    assert.match(await amount("profit"), /0\.30/);
    for (const [key, value] of [["price", "1.001"], ["price", "-1"], ["jobs", "0"], ["jobs", "2.5"], ["jobs", "10000"]]) {
      await fill(key, value);
      assert.equal(await dialog.locator("[data-estimate]").count(), 0);
      assert.equal(await dialog.locator(`input[name=${key}]`).getAttribute("aria-invalid"), "true");
      await fill(key, "1");
    }
    await click(page, "ล้างค่า", dialog);
    assert.equal(await dialog.locator("[data-estimate]").count(), 0);
    await fill("price", "555.55");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await click(page, "คำนวณราคา");
    assert.equal(await dialog.locator("input[name=price]").inputValue(), "");
    await click(page, "ปิดหน้าต่าง", dialog);
    await dialog.waitFor({ state: "detached" });
    page.off("request", watch);
    assert.deepEqual(writes, []);
  };
  try {
    const f = await buildFixtures({ admin, h });
    for (const [width, height] of [[360, 640], [768, 1024], [844, 390], [1440, 900]]) {
      const { page, context } = await open(f.ops, width, height);
      await page.locator("[data-dashboard=operating] .business-metrics").waitFor();
      await page.locator("[data-kpi=cash]").waitFor();
      assert.ok(await page.locator(".business-work").evaluate(n => n.getBoundingClientRect().top < document.querySelector(".cc").getBoundingClientRect().top));
      assert.match(await page.locator("[data-kpi=cash]").innerText(), /1,100\.00/);
      assert.ok(await page.getByRole("heading", { name: /งานวันนี้/ }).evaluate(n => n.getBoundingClientRect().top < innerHeight), `${width}x${height} work above fold`);
      await noOverflow(page);
      await shot(page, "dashboard-" + width);
      await estimate(page, width);
      if (width === 360) {
        await click(page, "เพิ่มเติม");
        const menu = page.getByRole("dialog");
        assert.ok(await menu.locator(".more-sheet").evaluate(n => !n.querySelector(".upgrade-section") || n.lastElementChild.matches(".upgrade-section")));
        await shot(page, "menu-360");
        await page.keyboard.press("Escape");
        await page.locator(".business-metric").first().click();
        await page.waitForURL(url => url.hash === "#/work/jobs?filter=req");
        await page.reload();
        await page.locator("#main[data-view=jobs]").waitFor();
        assert.equal(await page.getByRole("button", { name: /คำขอจองใหม่/ }).getAttribute("aria-pressed"), "true");
        await noOverflow(page);
      }
      await page.goto(origin + "/?login#/work/subscription");
      await page.locator(".plan-quick-compare").waitFor();
      const sub = (await h.request("GET", "/api/subscription", undefined, f.ops)).data;
      const plans = sub.self_service_plans;
      assert.equal(await page.locator(".plan-grid [data-plan]").count(), plans.length);
      for (const plan of plans) {
        const amount = plan.terms_price_satang ?? plan.price_satang;
        if (amount !== null) assert.ok((await page.locator(`[data-plan=${plan.code}] .plan-price`).innerText()).includes((amount / 100).toLocaleString("th-TH")));
      }
      const readiness = (await h.request("GET", "/api/marketplace/services", undefined, f.ops)).data;
      assert.equal(await page.locator(".plan-readiness").getAttribute("data-marketplace-readiness"), String(readiness.marketplace_open));
      await noOverflow(page);
      await shot(page, "plans-" + width);
      await context.close();
    }
    const { page, context } = await open(f.fresh, 390, 844);
    await page.locator("[data-dashboard=new] .setup-go").waitFor();
    assert.equal((await h.request("GET", "/api/subscription", undefined, f.fresh)).data.plan.code, "free");
    await shot(page, "setup-390");
    await estimate(page, 390);
    for (const [goal, title] of [
      ["own", "บริหารกิจการของตัวเอง"], ["marketplace", "เตรียมรับงานจาก Marketplace"],
      ["combined", "บริหารกิจการและรับงาน Marketplace"], ["migration", "ย้ายข้อมูลจากระบบเดิม"],
    ]) {
      await click(page, goal === "own" ? "เลือกเป้าหมาย" : "เปลี่ยนเป้าหมาย");
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("radio", { name: new RegExp(title) }).check();
      await dialog.locator("select[name=duration]").selectOption({ index: 1 });
      await click(page, "ใช้แนวทางนี้", dialog);
      await page.locator(`[data-setup-goal=${goal}]`).waitFor();
      assert.equal((await h.request("GET", "/api/services", undefined, f.fresh)).data.length, 0);
    }
    await page.reload();
    await page.locator("[data-setup-goal=migration]").waitFor();
    await click(page, "ตรวจและนำเข้ารายชื่อลูกค้า");
    await click(page, "นำเข้าลูกค้า");
    const importer = page.getByRole("dialog");
    await importer.locator("[name=source_label]").fill("Synthetic table");
    await importer.locator("textarea[name=data]").fill('email,name,phone\npx-import@example.test,"Synthetic, customer",0000000019\npx-import@example.test,Duplicate,0000000019');
    await click(page, "ตรวจข้อมูลก่อนนำเข้า", importer);
    assert.match(await importer.locator("[data-crm-import-review]").innerText(), /ข้ามข้อมูลซ้ำ 1 แถว/);
    assert.equal((await h.request("GET", "/api/customers", undefined, f.fresh)).data.length, 0);
    await click(page, "ยืนยันนำเข้าลูกค้า", importer);
    await importer.waitFor({ state: "hidden" });
    const customers = (await h.request("GET", "/api/customers", undefined, f.fresh)).data;
    assert.deepEqual(customers.map(c => c.name), ["Synthetic, customer"]);
    await page.goto(origin + "/?login#/work/catalog");
    await click(page, "ตรวจร่างบริการแรก");
    const editor = page.getByRole("dialog");
    assert.ok(await editor.locator("[name=name]").inputValue());
    await editor.locator("[name=price]").fill("600");
    await click(page, "บันทึก", editor);
    await editor.waitFor({ state: "hidden" });
    const saved = (await h.request("GET", "/api/services", undefined, f.fresh)).data;
    assert.equal(saved[0].price_satang, 60000);
    assert.ok(saved[0].first_min > 0);
    assert.equal((await h.request("GET", "/api/marketplace/services", undefined, f.fresh)).data.services[0].published, false);
    await page.goto(origin + "/?login#/work/dashboard");
    await click(page, "เปลี่ยนเป้าหมาย");
    const preset = page.getByRole("dialog");
    await preset.getByRole("radio", { name: /บริหารกิจการและรับงาน Marketplace/ }).check();
    const suggestedCategory = (await preset.locator("select[name=category]").selectOption({ index: 1 }))[0];
    await click(page, "ใช้แนวทางนี้", preset);
    await click(page, "ตรวจร่างบริการ Marketplace");
    await page.locator("[data-marketplace-draft]").waitFor();
    assert.equal(await page.locator("select[name=category_id]").inputValue(), suggestedCategory);
    assert.equal(await page.locator("input[name=published]").isChecked(), false);
    await click(page, "บันทึก", page.locator("#main [role=tabpanel]"));
    await page.getByText("บันทึกการตั้งค่า Marketplace แล้ว", { exact: true }).waitFor();
    const marketplaceDraft = (await h.request("GET", "/api/marketplace/services", undefined, f.fresh)).data;
    assert.deepEqual([marketplaceDraft.services[0].category_id, marketplaceDraft.services[0].published, marketplaceDraft.marketplace_open], [suggestedCategory, false, false]);
    await page.goto(origin + "/?login#/work/service");
    const warranty = page.getByRole("tab", { name: "ใบรับประกัน", exact: true });
    await warranty.waitFor();
    assert.match(await page.locator("#main").innerText(), /ยังไม่มีใบรับประกัน/);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator("[data-nav=settings]").click();
    const email = page.locator(".settings-page input[name=email]");
    await email.fill("unsaved-business-px@example.test");
    await page.goBack();
    const guard = page.getByRole("dialog", { name: "คุณมีข้อมูลที่ยังไม่ได้บันทึก" });
    await click(page, "กลับไปแก้ไขต่อ", guard);
    assert.equal(await email.inputValue(), "unsaved-business-px@example.test");
    await page.waitForURL(url => url.hash === "#/work/settings");
    const profile = (await h.request("GET", "/api/business-profile", undefined, f.fresh)).data;
    assert.notEqual(profile.email, "unsaved-business-px@example.test");
    await context.close();

    const gps = await open(f.fresh, 390, 844, "#/work/settings?tab=areas");
    const before = (await h.request("GET", "/api/service-areas", undefined, f.fresh)).data;
    await gps.page.evaluate(() => {
      Object.defineProperty(navigator.geolocation, "getCurrentPosition", { configurable: true, value: (success) => {
        window.deliverTestPosition = () => success({ coords: { latitude: 13.602, longitude: 100.599 } });
      } });
    });
    const picker = gps.page.locator(".area-add");
    await picker.locator("select[name=province_code]").selectOption("11");
    await click(gps.page, "ใช้ตำแหน่งปัจจุบัน", picker);
    await picker.locator("[data-locate=asking]").waitFor();
    await picker.locator("select[name=province_code]").selectOption("50");
    await gps.page.evaluate(() => window.deliverTestPosition());
    await picker.locator("[data-locate=province-changed]").waitFor();
    assert.equal(await picker.locator(".locate-picks button").count(), 0);
    assert.deepEqual((await h.request("GET", "/api/service-areas", undefined, f.fresh)).data, before);
    await gps.context.close();

    const accountant = await open(f.ops.accountant, 1440, 900, "#/work/settings?tab=data");
    await accountant.page.locator("#main[data-view=dashboard] [data-kpi=cash]").waitFor();
    assert.equal(await accountant.page.locator(".settings-page").count(), 0);
    assert.equal(await accountant.page.locator(".price-tool").count(), 1);
    const pay = accountant.page;
    await pay.locator("nav [data-nav=finance]:visible").first().click();
    await pay.locator("#main[data-view=finance]").waitFor();
    await pay.getByRole("tab", { name: "ค่าตอบแทนช่าง" }).click();
    const totals = pay.locator("[data-payroll] .kpi-value");
    await totals.first().waitFor();
    assert.deepEqual(await totals.allTextContents(), ["฿200.00", "฿350.00"]);
    await pay.locator(".pay-breakdown summary").first().click();
    await pay.locator(".pay-breakdown[open]").getByText("ต่องาน").waitFor();
    for (const width of [1440, 390]) {
      await pay.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await pay.locator(".pay-dates").evaluate(el => el.scrollIntoView({ block: "start" }));
      await noOverflow(pay);
      await shot(pay, "payroll-" + width);
    }
    await pay.getByLabel("ตั้งแต่วันที่", { exact: true }).fill("2020-01-01");
    await pay.getByLabel("ถึงวันที่", { exact: true }).fill("2020-01-31");
    await pay.getByText("ไม่มีค่าตอบแทนในช่วงนี้", { exact: true }).waitFor();
    assert.equal(await totals.count(), 0);
    await click(pay, "＋ บันทึกค่าตอบแทน");
    const wage = pay.getByRole("dialog");
    await wage.getByLabel("ฐานการคิด").selectOption("OVERTIME");
    await wage.getByLabel("ช่าง", { exact: true }).selectOption(f.ops.technician.user_id);
    await wage.getByLabel("จำนวนเงิน (บาท)").fill("89.75");
    const jobs = wage.locator("select[name=job_id]");
    assert.ok(await jobs.locator("option").count() > 1);
    await jobs.selectOption({ index: 1 });
    await click(pay, "บันทึก", wage);
    await wage.waitFor({ state: "hidden" });
    await pay.locator("[data-payroll]").getByText("฿289.75").waitFor();
    await pay.reload();
    await pay.getByRole("tab", { name: "ค่าตอบแทนช่าง" }).click();
    await pay.locator("[data-payroll]").getByText("฿289.75").waitFor();
    await pay.getByRole("button", { name: "กลับรายการ", exact: true }).first().click();
    await wage.getByLabel("เหตุผล").fill("แก้รายการทดสอบ");
    await click(pay, "กลับรายการ", wage);
    await wage.waitFor({ state: "hidden" });
    await pay.locator("[data-payroll]").getByText("฿200.00").waitFor();
    await noOverflow(pay);
    await accountant.context.close();
    // The integration journey exercises actual schedule creation on customer acceptance.
    await admin.query(`INSERT INTO service_schedules(tenant_id,customer_id,service_id,interval_days,reminder_offsets,last_service_on,next_due_on,source_job_id)
      SELECT tenant_id,customer_id,(snapshot->'lines'->0->>'service_id')::uuid,30,'{7}',current_date,current_date+30,id
      FROM jobs WHERE tenant_id=$1 AND state='ACCEPTED' ORDER BY start_at LIMIT 1`, [f.ops.tenant_id]);
    const customerDocs = await open(f.ops, 390, 844, "#/work/business");
    const crm = customerDocs.page;
    await crm.locator(".ld-row").filter({ hasText: "คุณลูกค้าทดสอบ" }).first().click();
    await crm.getByRole("tab", { name: /รอบบริการ/ }).click();
    await crm.locator(".mini-item").filter({ hasText: "ล้างแอร์ติดผนัง" }).getByText(/ครบกำหนด/).waitFor();
    await noOverflow(crm);
    await click(crm, "สร้างใบเสนอราคา");
    const quote = crm.getByRole("dialog");
    assert.equal(await quote.locator("select[name=customer_id] option").innerText(), "คุณลูกค้าทดสอบ");
    await quote.getByLabel("รายการ 1").fill("บริการทดสอบ");
    await quote.getByLabel("ราคาต่อหน่วย 1 (บาท)").fill("600.25");
    await click(crm, "ออกใบเสนอราคา", quote);
    await quote.waitFor({ state: "hidden" });
    await crm.locator(".ld-row").filter({ hasText: "คุณลูกค้าทดสอบ" }).first().click();
    await crm.getByRole("tab", { name: /เอกสาร/ }).click();
    await crm.locator(".mini-item").filter({ hasText: "ใบเสนอราคา" }).getByRole("button", { name: /เปิดเอกสาร/ }).click();
    await quote.getByText(/600\.25/).first().waitFor();
    await noOverflow(crm);
    await crm.keyboard.press("Escape");
    await crm.locator(".mini-item").filter({ hasText: "ใบเสร็จ" }).first().getByRole("button", { name: /เปิดเอกสาร/ }).click();
    await quote.getByRole("button", { name: "ดาวน์โหลด PDF" }).waitFor();
    await customerDocs.context.close();
    const dispatcher = await open(f.ops.dispatcher, 390, 844);
    await dispatcher.page.locator(".business-hero").waitFor();
    assert.equal(await dispatcher.page.locator(".price-tool").count(), 0);
    await dispatcher.context.close();
    const upgrade = await open(f.freebiz, 390, 844, "#/work/subscription");
    await click(upgrade.page, "อัปเกรดเป็น Business");
    const consent = upgrade.page.getByRole("dialog", { name: /ขอเปลี่ยนเป็น/ });
    await consent.getByRole("checkbox").check();
    await click(upgrade.page, "ส่งคำขอ", consent);
    await upgrade.page.locator("[data-plan=business] .is-pending").waitFor();
    const requested = (await h.request("GET", "/api/subscription", undefined, f.freebiz)).data;
    assert.equal(requested.plan.code, "free");
    assert.ok(requested.plan_requests.some(r => r.to_plan === "business" && r.status === "PENDING"));
    await upgrade.context.close();
    assert.deepEqual(errors, []);
    console.log("PASS Business UX on phone, tablet, landscape and desktop: pricing calculator, finance, routing/dirty state, role scope, governed plans, all presets, reviewed CRM import, GPS race and warranty count");
  } finally {
    await browser.close();
    await admin.end();
    await h.close();
  }
}).catch(e => { console.error(e.stack); process.exitCode = 1; });
