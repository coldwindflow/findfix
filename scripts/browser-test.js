"use strict";
const { chromium } = require("@playwright/test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
// URL/port come from the env file (APP_ORIGIN/PORT); evidence and failure folders from FF_EVIDENCE_DIR / FF_FAILURE_DIR.
const ORIGIN = require("../server/config").config().origin;
async function run() {
  const h = await harness(),
    browser = await chromium.launch({ headless: true }),
    errors = [];
  const prefix = crypto.randomBytes(4).toString("hex"),
    slug = `browser-${prefix}`,
    password = "Synthetic-password-123";
  const dir = path.resolve(process.env.FF_EVIDENCE_DIR || "docs/evidence/m01");
  fs.mkdirSync(dir, { recursive: true });
  const ownerContext = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    }),
    techContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
    }),
    customerContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
  const owner = await ownerContext.newPage(),
    tech = await techContext.newPage(),
    customer = await customerContext.newPage();
  for (const page of [owner, tech, customer])
    page.on("pageerror", (error) => errors.push(error.message));
  // the visible menu, or (customer app) the approved tabs and the Home call to action: scripts/lib/nav.js
  const nav = (page, label) => require("./lib/nav").go(page, label);
  // FF-V5-03: every customer booking is a request; the shop confirms it in the jobs screen ("คำขอจองใหม่" -> ยืนยันคำขอ -> ยืนยันนัดหมาย).
  const shopAccepts = async () => {
    await nav(owner, "งานบริการ");
    await owner.getByRole("group", { name: "กรองงานตามสถานะ" }).getByRole("button", { name: /^คำขอจองใหม่/ }).click();
    await owner.getByRole("button", { name: "ดูงาน", exact: true }).first().click();
    await owner.getByRole("button", { name: "ยืนยันคำขอ", exact: true }).click();
    await owner.getByRole("button", { name: "ยืนยันนัดหมาย", exact: true }).click();
    await owner.locator("[data-request='ACCEPTED']").waitFor({ timeout: 15000 }); // the reopened job says the shop confirmed it
    await owner.keyboard.press("Escape");
  };
  const shopDeclines = async (reason) => {
    await nav(owner, "งานบริการ");
    await owner.getByRole("group", { name: "กรองงานตามสถานะ" }).getByRole("button", { name: /^คำขอจองใหม่/ }).click();
    await owner.getByRole("button", { name: "ดูงาน", exact: true }).first().click();
    await owner.getByRole("button", { name: "ปฏิเสธคำขอ", exact: true }).click();
    await owner.locator("dialog[open] form").last().locator("[name=reason]").fill(reason);
    await owner.getByRole("button", { name: "ยืนยันปฏิเสธ", exact: true }).click();
    await owner.locator("[data-request='DECLINED']").waitFor({ timeout: 15000 });
    await owner.keyboard.press("Escape");
  };
  async function fill(page, label, value) {
    await page.getByLabel(label, { exact: true }).fill(String(value));
  }
  async function saveDialog(page, label = "บันทึก") {
    await page
      .getByRole("dialog")
      .getByRole("button", { name: label, exact: true })
      .click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
  }
  async function invite(role, label, email) {
    await nav(owner, "ทีมช่าง");
    await owner.getByRole("button", { name: "＋ เชิญสมาชิก" }).click();
    await fill(owner, "อีเมล", email);
    await owner.getByLabel("บทบาท", { exact: true }).selectOption(role);
    await owner.getByRole("button", { name: "สร้างลิงก์เชิญ" }).click();
    const link = await owner.locator(".link-box").getAttribute("href");
    await owner.getByRole("button", { name: "ปิดหน้าต่าง" }).click();
    return link;
  }
  async function accept(page, url, name) {
    await page.goto(url);
    await fill(page, "ชื่อผู้ใช้งาน", name);
    await fill(page, "รหัสผ่าน (บัญชีเดิมใช้รหัสผ่านเดิม)", password);
    await page.getByRole("button", { name: "ยอมรับคำเชิญ", exact: true }).click();
    await page.getByRole("navigation").waitFor();
  }
  async function overflow(page) {
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      ),
      false,
      "Horizontal overflow",
    );
  }
  try {
    await owner.goto(ORIGIN + "/?login");
    await owner
      .locator(".au-tabs")
      .getByRole("button", { name: "สร้างกิจการ", exact: true })
      .click();
    await fill(owner, "ชื่อผู้ใช้งาน", "เจ้าของกิจการทดสอบ");
    await fill(owner, "ชื่อกิจการ", "FindFix Demo • ทีมบริการทดสอบ");
    // SYS-01 FF-002: no business-code field; the server generates it.
    await fill(owner, "อีเมล", `${slug}@example.test`);
    await fill(owner, "รหัสผ่าน (อย่างน้อย 12 ตัวอักษร)", password);
    await owner
      .locator("form")
      .getByRole("button", { name: "สร้างกิจการ", exact: true })
      .click();
    await owner.getByRole("navigation").waitFor();
    await nav(owner, "บริการและราคา");
    await owner
      .getByRole("button", { name: "＋ เพิ่มบริการ", exact: true })
      .click();
    await fill(owner, "ชื่อบริการ", "ล้างแอร์ติดผนัง · ทดสอบ");
    await fill(owner, "ราคาต่อหน่วย (บาท)", "650");
    await saveDialog(owner);
    // SYS-02: business settings sections (สาขา, การรับจองและจัดคิว, พื้นที่ให้บริการ) replace the old single page.
    await nav(owner, "ตั้งค่ากิจการ");
    await owner.getByRole("tab", { name: "สาขา", exact: true }).click();
    await owner.locator(".settings-page [name=name]").fill("สาขาทดสอบ");
    await owner.locator(".settings-page [name=address]").fill("สถานที่สังเคราะห์สำหรับทดสอบ");
    await owner.locator(".settings-page").getByRole("button", { name: "เพิ่มสาขา", exact: true }).click();
    await owner.getByText("เพิ่มสาขาแล้ว", { exact: true }).waitFor();
    await owner.getByRole("tab", { name: "การรับจองและจัดคิว", exact: true }).click();
    for (const key of ["scheduled_enabled", "zone_filter", "urgent_enabled"]) await owner.locator(`[data-setting=${key}] input[type=checkbox]`).check();
    await owner.getByRole("button", { name: "บันทึกการเปิดรับจอง", exact: true }).click();
    await owner.getByText("บันทึกการเปิดรับจองแล้ว", { exact: true }).waitFor();
    // Service area by district (Bangkok, Phra Nakhon), chosen manually.
    await owner.getByRole("tab", { name: "พื้นที่ให้บริการ", exact: true }).click();
    await owner.locator(".area-manual select[name=province_code]").selectOption("10");
    await owner.locator(".area-manual select[name=district_code]").selectOption("1001");
    await owner.locator(".area-manual").getByRole("button", { name: "เพิ่มพื้นที่", exact: true }).click();
    await owner.locator('[data-area="1001"]').waitFor();
    const techUrl = await invite(
      "technician",
      "ช่างเทคนิค",
      `tech-${slug}@example.test`,
    );
    await accept(tech, techUrl, "ช่างทดสอบ");
    await nav(owner, "ทีมช่าง");
    await owner.getByRole("button", { name: "＋ เพิ่มโปรไฟล์ช่าง" }).click();
    await fill(owner, "วันทำงาน (0=อาทิตย์ ถึง 6=เสาร์)", "0,1,2,3,4,5,6");
    await owner
      .getByRole("dialog")
      .getByLabel("ล้างแอร์ติดผนัง · ทดสอบ", { exact: true })
      .check();
    await saveDialog(owner);
    await owner
      .getByRole("button", { name: "แก้ไขการรับงาน", exact: true })
      .click();
    await owner.getByRole("dialog").getByLabel("พื้นที่หลัก").selectOption("D1001");
    await saveDialog(owner);
    const customerUrl = await invite(
      "customer",
      "ลูกค้า",
      `customer-${slug}@example.test`,
    );
    await accept(customer, customerUrl, "ลูกค้าทดสอบ");
    await nav(customer, "ข้อมูลและสถานที่");
    await fill(customer, "ชื่อผู้ติดต่อ", "ลูกค้าสังเคราะห์");
    await fill(customer, "เบอร์โทร", "0000000000");
    await customer
      .locator("form")
      .getByRole("button", { name: "บันทึก", exact: true })
      .click();
    await customer.getByRole("button", { name: "＋ เพิ่มสถานที่" }).click();
    await fill(customer, "ชื่อสถานที่", "บ้านทดสอบ");
    await fill(customer, "ที่อยู่", "ที่อยู่สังเคราะห์ ไม่มีลูกค้าจริง");
    await customer.getByRole("dialog").locator("select[name=province_code]").selectOption("10");
    await customer.getByRole("dialog").locator("select[name=district_code]").selectOption("1001");
    await fill(customer, "ละติจูด (ถ้ามี)", "1.5");
    await fill(customer, "ลองจิจูด (ถ้ามี)", "2.5");
    await saveDialog(customer);
    await nav(customer, "จองบริการ");
    for (const width of [320, 360, 390, 430, 768, 1024, 1440]) {
      await customer.setViewportSize({ width, height: 844 });
      await overflow(customer);
      if ([320, 390, 768, 1440].includes(width)) await customer.screenshot({ path: path.join(dir, `customer-booking-${width}.png`), fullPage: true });
    }
    await customer.setViewportSize({ width: 390, height: 844 });
    await customer.getByRole("button", { name: "ถัดไป: เลือกเวลา" }).click();
    const date = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    await fill(customer, "วันที่ต้องการรับบริการ", date);
    await customer.reload();
    await customer.getByRole("navigation").waitFor();
    await nav(customer, "จองบริการ");
    assert.equal(
      await customer
        .getByLabel("วันที่ต้องการรับบริการ", { exact: true })
        .inputValue(),
      date,
    );
    await customer.getByRole("button", { name: "ค้นหาเวลาว่าง" }).click();
    await customer.getByRole("button", { name: "09:00", exact: true }).click();
    await overflow(customer);
    await customer.screenshot({
      path: path.join(dir, "customer-booking-mobile.png"),
      fullPage: true,
    });
    await customer.getByRole("button", { name: "ถัดไป: ตรวจสอบ" }).click();
    await customer
      .getByRole("button", { name: "ส่งคำขอจอง", exact: true })
      .click();
    await customer.getByRole("dialog").waitFor();
    assert(
      await customer
        .getByRole("dialog")
        .getByText("รอร้านยืนยัน", { exact: true })
        .first()
        .isVisible(),
      "the customer's booking is a request the shop confirms",
    );
    await customer.getByRole("dialog").locator('img[src*="state-pending-response"]').evaluate(img => img.decode());
    await customer.screenshot({ path: path.join(dir, "booking-confirmation-390.png") });
    await customer.getByRole("button", { name: "ปิดหน้าต่าง" }).click();
    await shopAccepts();
    h.setTime(`${date}T09:00:00+07:00`); // Test-only domain clock; production uses actual time.
    await nav(tech, "งานบริการ");
    await tech.getByRole("button", { name: "ดูงาน", exact: true }).click();
    await tech.getByRole("button", { name: "ยืนยันรับงาน", exact: true }).click();
    await tech.getByRole("button", { name: "เริ่มเดินทาง", exact: true }).click();
    await nav(customer, "งานบริการ");
    await customer.getByRole("button", { name: "ดูงาน", exact: true }).click();
    await customer
      .getByRole("button", { name: "ยืนยันช่างถึงหน้างาน", exact: true })
      .click();
    await customer
      .getByRole("button", { name: "ยืนยันช่างและขอบเขตบริการ", exact: true })
      .click();
    await customer
      .getByRole("heading", { name: "ยืนยันช่างและขอบเขตบริการ", exact: true })
      .waitFor({ state: "hidden" });
    await customer
      .getByRole("dialog")
      .getByText("กำลังเดินทาง", { exact: true })
      .waitFor();
    await customer.getByRole("button", { name: "ปิดหน้าต่าง" }).click();
    await tech
      .getByRole("button", { name: "โหลดสถานะล่าสุด", exact: true })
      .click();
    await tech
      .getByRole("button", { name: "เช็กอิน / เริ่มงาน", exact: true })
      .click();
    await fill(tech, "บันทึกงานที่ทำ", "ทำความสะอาดและตรวจระบบด้วยข้อมูลสังเคราะห์");
    await tech.getByLabel("ตรวจสอบความปลอดภัยแล้ว", { exact: true }).check();
    await tech.getByLabel("ทำบริการตามข้อตกลงแล้ว", { exact: true }).check();
    await tech
      .getByLabel("ตรวจสอบและทำความสะอาดพื้นที่แล้ว", { exact: true })
      .check();
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTioAAAAASUVORK5CYII=",
      "base64",
    );
    await tech
      .getByLabel("ภาพหลักฐาน (PNG/JPEG สูงสุด 1 MB)", { exact: true })
      .setInputFiles({
        name: "synthetic-evidence.png",
        mimeType: "image/png",
        buffer: png,
      });
    await tech.getByRole("button", { name: "บันทึกหลักฐาน", exact: true }).click();
    await tech
      .getByText("ทำความสะอาดและตรวจระบบด้วยข้อมูลสังเคราะห์", { exact: true })
      .waitFor();
    await tech
      .getByText("ทำความสะอาดและตรวจระบบด้วยข้อมูลสังเคราะห์", { exact: true })
      .scrollIntoViewIfNeeded();
    await overflow(tech);
    await tech.screenshot({
      path: path.join(dir, "technician-evidence-mobile.png"),
      fullPage: true,
    });
    await tech.getByRole("button", { name: "ส่งมอบงาน", exact: true }).click();
    await tech
      .getByRole("button", { name: "ส่งมอบให้ลูกค้ายืนยัน", exact: true })
      .click();
    await tech
      .getByRole("dialog")
      .getByText("รอลูกค้ายืนยัน", { exact: true })
      .waitFor();
    await nav(customer, "งานบริการ");
    await customer.getByRole("button", { name: "ดูงาน", exact: true }).click();
    await customer
      .getByRole("button", { name: "ยืนยันรับมอบงาน", exact: true })
      .click();
    await customer
      .getByRole("dialog")
      .last()
      .getByRole("button", { name: "ยืนยันรับมอบงาน", exact: true })
      .click();
    await customer
      .getByRole("dialog")
      .getByText("ลูกค้ายืนยันแล้ว", { exact: true })
      .waitFor();
    await customer.screenshot({
      path: path.join(dir, "customer-completion-mobile.png"),
      fullPage: true,
    });
    await nav(owner, "ภาพรวม");
    // SYS02-PX WP01: the accepted job's value (฿650) is no longer shown as money. Money comes from invoices and payments; with none yet the
    // dashboard says so instead of showing the job value or unexplained zeros.
    await owner.locator("[data-dashboard=operating]").waitFor();
    await owner.locator("[data-money-empty]").waitFor();
    assert.equal(await owner.getByText("฿650.00", { exact: true }).count(), 0, "job value is not presented as revenue or cash");
    await overflow(owner);
    await owner.screenshot({
      path: path.join(dir, "dashboard-desktop.png"),
      fullPage: true,
    });
    await nav(owner, "ปฏิทินงาน");
    await owner.getByLabel("ไปยังวันที่", { exact: true }).fill(date);
    await owner.locator(".agenda").getByText("ช่างทดสอบ", { exact: false }).first().waitFor();
    const techFilter = owner.getByRole("group", { name: "กรองตามช่าง" });
    await techFilter.getByRole("button", { name: /^รอจัดช่าง/ }).click();
    await owner.getByText("ไม่มีงานตามตัวกรอง", { exact: true }).waitFor();
    await techFilter.getByRole("button", { name: /^ทุกคน/ }).click();
    await owner.locator(".agenda").getByText("ช่างทดสอบ", { exact: false }).first().waitFor();
    await owner.screenshot({
      path: path.join(dir, "calendar-desktop.png"),
      fullPage: true,
    });
    await owner.setViewportSize({ width: 390, height: 844 });
    await overflow(owner);
    await owner.screenshot({
      path: path.join(dir, "calendar-mobile.png"),
      fullPage: true,
    });
    // Real reload persistence, authenticated customer scope and keyboard focus.
    await customer.reload();
    await customer.getByRole("navigation").waitFor();
    await nav(customer, "งานบริการ");
    await customer
      .locator(".bk-list")
      .getByText("ลูกค้ายืนยันแล้ว", { exact: true })
      .waitFor({ state: "visible" });
    await owner.keyboard.press("Tab");
    assert(
      await owner.evaluate(() => document.activeElement !== document.body),
    );
    const countBefore = (
      await (
        await customer.request.get(ORIGIN+"/api/jobs")
      ).json()
    ).length;
    await nav(customer, "จองบริการ");
    await customer.getByRole("button", { name: "ถัดไป: เลือกเวลา" }).click();
    await fill(
      customer,
      "วันที่ต้องการรับบริการ",
      new Date(Date.now() + 16 * 86400000).toISOString().slice(0, 10),
    );
    await customer.getByRole("button", { name: "ค้นหาเวลาว่าง" }).click();
    await customer.getByRole("button", { name: "09:00", exact: true }).click();
    await customer.getByRole("button", { name: "ถัดไป: ตรวจสอบ" }).click();
    let dropped = false;
    await customer.route("**/api/jobs", async (route) => {
      if (route.request().method() === "POST" && !dropped) {
        dropped = true;
        await route.fetch();
        await route.abort("connectionfailed");
      } else await route.continue();
    });
    await customer
      .getByRole("button", { name: "ส่งคำขอจอง", exact: true })
      .click();
    await customer
      .getByRole("alert")
      .getByText("เชื่อมต่อไม่ได้ ตรวจสอบเครือข่ายแล้วลองอีกครั้ง", { exact: true })
      .waitFor();
    await customer.unroute("**/api/jobs");
    await customer.reload();
    await customer.getByRole("navigation").waitFor();
    await nav(customer, "จองบริการ");
    await customer
      .getByRole("button", { name: "ตรวจสอบ / ส่งรายการเดิมอีกครั้ง", exact: true })
      .click();
    await customer.getByRole("dialog").waitFor();
    assert.equal(
      (
        await (
          await customer.request.get(ORIGIN+"/api/jobs")
        ).json()
      ).length,
      countBefore + 1,
      "Lost response/reload must not duplicate booking",
    );
    await customer.getByRole("button", { name: "ปิดหน้าต่าง" }).click();
    await shopDeclines("ทดสอบการส่งซ้ำ: ปิดคำขอนี้"); // the retried request is answered, so the next request is the only one open
    await tech.reload();
    await nav(tech, "โปรไฟล์");
    const history = tech.locator("section.card").filter({ has: tech.getByRole("heading", { name: "ประวัติงานที่เสร็จแล้ว" }) });
    await history.getByText("ลูกค้ายืนยันแล้ว", { exact: true }).waitFor();
    await tech.screenshot({ path: path.join(dir, "technician-history-mobile.png"), fullPage: true });
    await tech.getByRole("button", { name: "งานด่วนที่เสนอ", exact: true }).click();
    await tech.locator("#main h1").first().waitFor();
    await tech.getByRole("button", { name: "บันทึกความพร้อม" }).click();
    await tech.getByText("เปิดรับงานด่วนแล้ว", { exact: true }).waitFor();
    await nav(customer, "จองบริการ");
    await customer
      .getByLabel("รูปแบบงาน", { exact: true })
      .selectOption("urgent");
    await customer
      .getByLabel("กลุ่มช่างสำหรับงานด่วน", { exact: true })
      .selectOption("company");
    await customer
      .getByLabel("อนุญาตให้ช่างเสนอเวลาอื่น", { exact: true })
      .selectOption("true");
    await customer.getByRole("button", { name: "ถัดไป: เลือกเวลา" }).click();
    const urgentDate = new Date(Date.now() + 24 * 86400000)
      .toISOString()
      .slice(0, 10);
    await fill(customer, "วันที่ต้องการรับบริการ", urgentDate);
    await customer.getByRole("button", { name: "ค้นหาเวลาว่าง" }).click();
    await customer.getByRole("button", { name: "09:00", exact: true }).click();
    await customer.getByRole("button", { name: "ถัดไป: ตรวจสอบ" }).click();
    await customer
      .getByRole("button", { name: "ส่งคำขอจอง", exact: true })
      .click();
    await customer.getByRole("dialog").waitFor();
    await customer.getByRole("dialog").locator('img[src*="state-pending-response"]').evaluate(img => img.decode());
    assert.equal(await customer.getByRole("dialog").locator('img[src*="booking-confirmed"]').count(), 0);
    await customer.screenshot({ path: path.join(dir, "booking-pending-390.png") });
    await shopAccepts(); // the shop confirms the urgent request; the engine then offers it to ready technicians
    await tech.getByRole("button", { name: "รีเฟรช", exact: true }).click();
    await tech.getByLabel("เสนอวันที่", { exact: true }).waitFor();
    await tech.screenshot({ path: path.join(dir, "technician-offer-mobile.png"), fullPage: true });
    await fill(tech, "เสนอวันที่", urgentDate);
    await fill(tech, "เสนอเวลา", "11:00");
    await fill(tech, "เหตุผล", "ทดสอบเวลาใหม่");
    await tech.getByRole("button", { name: "เสนอเวลาอื่น", exact: true }).click();
    await tech.getByText("ส่งเวลาที่เสนอให้ผู้ดูแลแล้ว", { exact: true }).waitFor();
    await nav(owner, "งานบริการ");
    await owner.getByRole("group", { name: "กรองงานตามสถานะ" }).getByRole("button", { name: /^ต้องดำเนินการ/ }).click();
    await owner
      .getByRole("button", { name: "ดูงาน", exact: true })
      .first()
      .click();
    await owner.getByRole("button", { name: "เลือกเวลานี้ส่งให้ลูกค้ายืนยัน" }).click();
    await owner
      .getByRole("button", { name: "เลือกเวลานี้ส่งให้ลูกค้ายืนยัน" })
      .waitFor({ state: "hidden" });
    await customer.getByRole("button", { name: "โหลดสถานะล่าสุด" }).click();
    await customer
      .getByLabel("การตัดสินใจเลื่อนนัด", { exact: true })
      .selectOption("true");
    await customer
      .getByRole("button", { name: "ยืนยันการเลื่อนนัด", exact: true })
      .click();
    await customer
      .getByRole("dialog")
      .getByText("ยืนยันคิวแล้ว", { exact: true })
      .waitFor();
    const confirmed = (
      await (
        await customer.request.get(ORIGIN+"/api/jobs")
      ).json()
    ).find((j) => j.mode === "urgent");
    assert.equal(confirmed.state, "CONFIRMED");
    assert.equal(
      Date.parse(confirmed.start_at),
      Date.parse(urgentDate + "T11:00:00+07:00"),
    );
    console.log(
      "PASS browser urgent alternate time: technician proposes, owner selects, customer confirms the persisted appointment.",
    );
    assert.deepEqual(errors, [], "Browser runtime errors");
    console.log(
      "PASS browser E2E: tenant → service/branch → invitations → technician profile → customer/site → 3-step booking → assignment/travel/customer arrival acknowledgement/checkin → photo/checklist → completion → customer approval → reload; lost-response retry persists exactly once; desktop/mobile screenshots; no overflow or runtime errors.",
    );
  } catch (error) {
    const failureDir = path.resolve(process.env.FF_FAILURE_DIR || ".local/browser-failures");
    fs.mkdirSync(failureDir, { recursive: true });
    for (const [name, page] of [
      ["owner", owner],
      ["technician", tech],
      ["customer", customer],
    ])
      await page
        .screenshot({
          path: path.join(failureDir, `failure-${name}.png`),
          fullPage: true,
        })
        .catch(() => {});
    throw error;
  } finally {
    await browser.close();
    await h.close();
  }
}
withTestDatabase(run).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
