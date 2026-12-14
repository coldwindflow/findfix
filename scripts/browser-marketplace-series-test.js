"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { chromium, expect } = require("@playwright/test");
const { Client } = require("pg");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { seedMarketplace, PASSWORD } = require("./lib/mp-fixture");
const { FEES } = require("./lib/commercial-catalogue");
const nav = require("./lib/nav");
const { config } = require("../server/config");

const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
const dateOf = (v) => new Date(v.start_at).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });

async function run() {
  const h = await harness();
  const origin = config().origin;
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const browser = await chromium.launch();
  const errors = [], evidence = process.env.FF_EVIDENCE_DIR;
  if (evidence) fs.mkdirSync(evidence, { recursive: true });
  const req = (m, p, b, s, hdr = {}) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...hdr });
  const expectApi = async (method, route, body, session, status = 201) => {
    const r = await req(method, route, body, session);
    assert.equal(r.status, status, `${method} ${route} ${JSON.stringify(r.data)}`);
    return r;
  };
  const shot = async (page, name) => { if (evidence) await page.screenshot({ path: path.join(evidence, name), fullPage: true }); };
  async function asUser(cookie, width) {
    const context = await browser.newContext({ viewport: { width, height: 860 }, locale: "th-TH" });
    const [name, value] = cookie.split("=");
    await context.addCookies([{ name, value, url: origin, httpOnly: true, sameSite: "Strict" }]);
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    return page;
  }
  const responsive = (p) => p.evaluate(() => {
    const d = document.querySelector("dialog[open]");
    return document.documentElement.scrollWidth <= innerWidth + 1 && (!d || d.scrollWidth <= d.clientWidth + 1);
  });
  try {
    const f = await seedMarketplace({ req, admin, tag: "mpseriesui" });
    const { tenant, slug } = f.providers.find((p) => p.key === "p1");
    process.env.FINDFIX_SYNTHETIC_CREDIT = "true";
    await admin.query("INSERT INTO authz.synthetic_credit_tenants(tenant_id,reason) VALUES($1,'Synthetic browser fixture')", [tenant.id]);
    const editorUser = await h.register("mpseries-credit-editor");
    await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [editorUser.user_id]);
    await admin.query("INSERT INTO platform_admin_scopes(user_id,scope) VALUES($1,'MONETIZATION_EDIT')", [editorUser.user_id]);
    await admin.query(`INSERT INTO platform_admin_scopes(user_id,scope) SELECT a.user_id,added.name FROM platform_admin_scopes a
      CROSS JOIN (VALUES ('MONETIZATION_APPROVE'),('MONETIZATION_ACTIVATE')) added(name) WHERE a.scope='MODERATION_ADMIN'`);
    const editor = await expectApi("POST", "/api/platform/login", { email: editorUser.email, password: PASSWORD });
    const fee = await expectApi("POST", "/api/platform/policies", { kind: "MARKETPLACE_FEE", ...FEES[0] }, { cookie: editor.cookie, csrf: editor.data.csrf_token });
    await expectApi("POST", `/api/platform/policies/${fee.data.id}/approve`, { note: "Synthetic credit browser proof" }, f.moderator);
    await admin.query("UPDATE platform_settings SET value='true' WHERE key='policy_governance_active'");
    await expectApi("POST", `/api/platform/policies/${fee.data.id}/activate`, {}, f.moderator);
    const consolePage = await asUser(f.moderator.cookie, 1440);
    await consolePage.goto(origin + "/platform.html");
    await consolePage.locator(`[data-tenant="${slug}"]`).getByRole("button", { name: "เครดิตทดสอบ", exact: true }).click();
    const platformCredit = consolePage.getByRole("dialog", { name: /^เครดิตกิจการ/ });
    await platformCredit.getByRole("button", { name: "เพิ่มเครดิตทดสอบ", exact: true }).click();
    const grant = consolePage.getByRole("dialog", { name: "เพิ่มเครดิตทดสอบ", exact: true });
    await grant.getByLabel("ประเภทเครดิต").selectOption("PAID");
    await grant.getByLabel("จำนวน (บาท)").fill("300");
    await grant.getByLabel("เหตุผล").fill("Synthetic browser grant");
    await grant.getByRole("button", { name: "เพิ่มเครดิต", exact: true }).click();
    await expect(platformCredit.getByText("Synthetic browser grant", { exact: true })).toBeVisible();
    await platformCredit.getByRole("button", { name: "ตั้งค่าการทดสอบ", exact: true }).click();
    const pilot = consolePage.getByRole("dialog", { name: "เลือกเครดิตที่ใช้ทดสอบ", exact: true });
    await pilot.getByLabel("ประเภทสำหรับหักค่าธรรมเนียม").selectOption("PAID");
    await pilot.getByLabel("เหตุผล").fill("Synthetic booking credit");
    await pilot.getByRole("button", { name: "บันทึก", exact: true }).click();
    await expect(platformCredit.getByText("ทดสอบหักค่าธรรมเนียมจากเครดิตชำระ", { exact: true })).toBeVisible();
    await expectApi("PUT", `/api/marketplace/services/${tenant.service.id}`, { mode: "BOTH", published: true, category_id: f.categories.aircon }, tenant.owner, 200);
    await admin.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'MARKETPLACE',true,'synthetic browser test')", [tenant.id]);
    const { data: { services: [service] } } = await expectApi("GET", `/api/public/providers/${slug}/services`, undefined, undefined, 200);
    const shopper = await expectApi("POST", "/api/network/register", { email: "mpseries-ui-buyer@example.test", password: PASSWORD,
      name: "Synthetic shopper", role: "consumer" });
    const phone = await asUser(shopper.cookie, 390);
    await phone.goto(`${origin}/marketplace.html#/book/${slug}/${service.id}`);
    await phone.getByRole("button", { name: "จองหลายครั้ง / นัดประจำ" }).click();
    await expect(phone.getByRole("heading", { name: "จองหลายครั้ง / นัดประจำ" })).toBeVisible();
    await phone.getByLabel("รูปแบบการนัด").selectOption("RECURRING");
    await phone.getByLabel("วันนัดแรก").fill(day(7));
    await phone.getByLabel("เวลารอบปกติ").fill("10:00");
    await phone.getByRole("button", { name: "กำหนดบริการและเวลารายรอบ" }).click();
    const second = phone.getByRole("group", { name: "รอบที่ 2", exact: true });
    await second.getByLabel("จำนวน", { exact: true }).fill("2");
    await phone.getByLabel("เบอร์โทร", { exact: true }).fill("0000000100");
    await phone.getByLabel("ที่อยู่ให้บริการ", { exact: true }).fill("Synthetic booking site");
    await phone.getByRole("button", { name: "ตรวจคิวและราคาทั้งชุด" }).click();
    await expect(phone.getByText("รวมค่าบริการ ฿1,800.00", { exact: true })).toBeVisible();
    await expect(phone.getByText(/90 นาที · ฿1,200.00/)).toBeVisible();
    assert.ok(await responsive(phone));
    await shot(phone, "marketplace-series-quote-390.png");
    const networkWrite = phone.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/consumer/instant/series"));
    await phone.getByRole("button", { name: "ส่งคำขอทั้งชุด" }).click();
    const created = await networkWrite;
    assert.equal(created.status(), 201, await created.text());
    const series = await created.json();
    assert.deepEqual(series.visits.map((v) => [v.state, v.price_satang, dateOf(v)]), [["REQUESTED", 60000, day(7)], ["REQUESTED", 120000, day(14)]]);
    await expect(phone.locator("[data-marketplace-visit]")).toHaveCount(2);
    await expect(phone.getByRole("button", { name: "ยืนยันนัดที่รอทั้งหมด" })).toHaveCount(0);
    await phone.getByRole("button", { name: "‹ การจอง" }).click();
    await phone.getByRole("button", { name: /ดูชุดนัดกับ/ }).click();
    await expect(phone.locator("[data-marketplace-series]")).toHaveAttribute("data-marketplace-series", series.id);

    const shop = await asUser(tenant.owner.cookie, 1440);
    await shop.goto(origin + "/?login");
    await nav.go(shop, "งานบริการ");
    await shop.locator(`[data-job="${series.visits[0].id}"]`).getByRole("button", { name: "ดูงาน" }).click();
    await shop.getByRole("button", { name: "ดูและจัดการชุดนัด" }).click();
    const management = shop.getByRole("dialog", { name: "จัดการชุดนัด" });
    await management.getByRole("button", { name: "ยืนยันนัดที่รอทั้งหมด" }).click();
    await expect(management.locator("[data-series-visit][data-state=CONFIRMED]")).toHaveCount(2);
    await management.getByLabel("เลื่อนกี่วัน", { exact: false }).fill("1");
    await management.getByLabel("เหตุผลที่เสนอเลื่อน").fill("Synthetic change request");
    await management.getByRole("button", { name: "เสนอเลื่อนทั้งชุด" }).click();
    await expect(management.locator("[data-series-proposal]")).toBeVisible();
    assert.ok(await responsive(shop));
    await shot(shop, "marketplace-series-merchant-1440.png");

    await phone.reload();
    await phone.getByLabel("การตัดสินใจ").selectOption("accept");
    await phone.getByRole("button", { name: "บันทึกการตัดสินใจทั้งชุด" }).click();
    await expect(phone.getByRole("heading", { name: "ข้อเสนอเลื่อนทั้งชุด" })).toHaveCount(0);
    const moved = (await admin.query("SELECT state,start_at FROM jobs WHERE booking_series_id=$1 ORDER BY visit_number", [series.id])).rows;
    assert.deepEqual(moved.map((j) => [dateOf(j), j.state]), [[day(8), "CONFIRMED"], [day(15), "CONFIRMED"]]);
    await phone.getByLabel("เหตุผลที่ยกเลิกชุดนัด").fill("Synthetic test finished");
    const cancelled = phone.waitForResponse((r) => r.url().endsWith(`/booking-series/${series.id}/cancel`) && r.request().method() === "POST");
    await phone.getByRole("button", { name: "ยกเลิกนัดที่เหลือทั้งชุด" }).click();
    assert.equal((await cancelled).status(), 201);
    const e = await admin.query("SELECT status FROM engagements WHERE origin_evidence->>'booking_series_id'=$1", [series.id]);
    assert.deepEqual(e.rows, [{ status: "CANCELLED" }, { status: "CANCELLED" }]);
    await shop.keyboard.press("Escape");
    await expect(management).toHaveCount(0);
    await nav.go(shop, "เครือข่ายผู้ให้บริการ");
    const shopCredit = shop.locator("[data-merchant-credit]");
    await expect(shopCredit.getByText("หักค่าธรรมเนียม", { exact: true })).toHaveCount(2);
    await expect(shopCredit.getByRole("row", { name: /^เครดิตชำระ / })).toContainText("฿84.00");
    await expect(shopCredit.getByRole("row", { name: /^เครดิตชำระ / })).toContainText("฿216.00");
    await shot(shop, "merchant-credit-1440.png");
    const shopMobile = await asUser(tenant.owner.cookie, 390);
    await shopMobile.goto(origin + "/?login");
    await nav.go(shopMobile, "เครือข่ายผู้ให้บริการ");
    await expect(shopMobile.locator("[data-merchant-credit]").getByText("หักค่าธรรมเนียม", { exact: true })).toHaveCount(2);
    assert.ok(await responsive(shopMobile));
    await shot(shopMobile, "merchant-credit-390.png");
    assert.deepEqual(errors, []);
    console.log("PASS Marketplace series and synthetic merchant credits at 390/1440: quotes, confirmation, cancellation, grant, fee history and reconciled balances");
  } finally {
    await browser.close();
    await admin.end();
    await h.close();
  }
}

withTestDatabase(run).catch((e) => { console.error(e); process.exitCode = 1; });
