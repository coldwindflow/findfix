"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { chromium } = require("@playwright/test");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { go } = require("./lib/nav");
const { PLANS } = require("./lib/commercial-catalogue");

withTestDatabase(async () => {
  const h = await harness(), browser = await chromium.launch();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const origin = process.env.APP_ORIGIN;
  const output = process.env.FF_EVIDENCE_DIR || path.resolve(".local/sys02-closure");
  fs.mkdirSync(output, { recursive: true });
  const must = async (who, method, url, body, status = 200) => {
    const r = await h.request(method, url, body, who, { "Idempotency-Key": randomUUID() });
    assert.equal(r.status, status, url + " " + JSON.stringify(r.data));
    return r.data;
  };
  const session = async (who, width) => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    await context.addCookies([{ name: "ff_session", value: who.cookie.split("=")[1], url: origin }]);
    const page = await context.newPage();
    await page.goto(origin + "/?login");
    return page;
  };
  const shot = async (page, name) => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name + " layout");
    await page.screenshot({ path: path.join(output, name + ".png") });
  };
  try {
    for (const width of [390, 1440]) {
      const owner = await h.register("closure-" + width);
      const profile = await must(owner, "GET", "/api/business-profile");
      await must(owner, "PUT", "/api/business-profile", { name: profile.name, version: profile.version,
        timezone: profile.timezone, email: "internal-staff@example.test" });
      await must(owner, "PUT", "/api/service-areas", { areas: [{ area_code: "1009", active: true }] });
      const service = await must(owner, "POST", "/api/services", {
        name: "บริการทดสอบ", price_satang: 50000, first_min: 60, additional_min: 30,
      }, 201);
      const page = await session(owner, width);
      const guide = page.locator(".setup-guide");
      // SYS02-PX-CLOSURE: the guide shows only the next step by default; a person opens the six-step list to reach any step.
      const openSteps = async () => { const t = guide.locator(".setup-toggle"); await t.waitFor(); if (await t.getAttribute("aria-expanded") === "false") await t.click(); };
      const row = label => guide.locator("[data-setup-status]").filter({ hasText: label });
      const status = async (label, expected) => {
        const item = row(label);
        await page.locator(`[data-setup-status="${expected}"]`).filter({ hasText: label }).waitFor({ state: "attached" });
        assert.equal(await item.getAttribute("data-setup-status"), expected);
      };
      await guide.locator('.setup-count[aria-label="ตั้งค่าแล้ว 3 จาก 6 ขั้นตอน"]').waitFor();
      await shot(page, "dashboard-" + width);
      await go(page, "ตั้งค่ากิจการ");
      const tabs = page.locator(".settings-page .tabbar");
      await tabs.waitFor();
      const overflows = await tabs.evaluate(bar => bar.scrollWidth > bar.clientWidth + 2);
      if (overflows) await page.locator(".settings-page .tabs-more-right").waitFor();
      await page.getByRole("tab", { name: "การรับจองและจัดคิว" }).click();
      await page.locator(".settings-page .help-btn").first().click();
      const popover = await page.locator(".settings-page .help-pop:not([hidden])").boundingBox();
      assert.ok(popover && popover.x >= 0 && popover.x + popover.width <= width + 1);
      await shot(page, "help-popover-" + width);
      await go(page, "ภาพรวม");
      await openSteps(); await guide.getByRole("button", { name: "เปิดวันและเวลาทำงาน", exact: true }).click();
      await page.getByLabel("รูปแบบเวลา").selectOption("ranges");
      await page.getByLabel("เวลาปกติ เริ่ม 1").fill("09:30");
      await page.getByLabel("เวลาปกติ สิ้นสุด 1").fill("16:30");
      const save = page.getByRole("button", { name: "บันทึกนโยบายที่ตรวจแล้ว" });
      const preview = page.getByRole("button", { name: "ตรวจคิวและงานที่ได้รับผลกระทบ" });
      assert.ok(await save.isDisabled());
      await preview.click();
      await page.getByText("ตรวจคิวแล้ว สามารถบันทึกเวลาทำการได้", { exact: true }).waitFor();
      assert.ok(await save.isEnabled());
      await page.getByLabel("เวลาปกติ สิ้นสุด 1").fill("17:00");
      assert.ok(await save.isDisabled());
      await preview.click();
      await save.click();
      await page.getByText("บันทึกเวลาทำการแล้ว", { exact: true }).waitFor();
      await shot(page, "hours-saved-" + width);
      assert.deepEqual((await must(owner, "GET", "/api/scheduling-policy")).policy.layers.tenant.w1.regular, [[570, 1020]]);
      await page.reload();
      await page.locator("#main[data-view=hours]").waitFor();
      assert.equal(await page.getByLabel("เวลาปกติ สิ้นสุด 1").inputValue(), "17:00");
      await go(page, "ภาพรวม");
      await status("วันและเวลาทำงาน", "done");
      await openSteps(); await guide.getByRole("button", { name: "เปิดวันและเวลาทำงาน", exact: true }).click();
      assert.equal(await page.getByLabel("เวลาปกติ เริ่ม 1").inputValue(), "09:30");
      assert.equal(await page.getByLabel("เวลาปกติ สิ้นสุด 1").inputValue(), "17:00");

      const tech = await h.invite(owner, "technician", "sole-" + width);
      await go(page, "ภาพรวม");
      await status("ช่างที่พร้อมรับงาน", "pending");
      await openSteps(); await guide.getByRole("button", { name: "เปิดช่างที่พร้อมรับงาน", exact: true }).click();
      await page.getByRole("button", { name: "＋ เพิ่มโปรไฟล์ช่าง" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("บริการทดสอบ", { exact: true }).check();
      await dialog.getByRole("button", { name: "บันทึก", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual((await must(owner, "GET", "/api/technicians")).map(t => t.id), [tech.user_id]);
      await go(page, "ภาพรวม");
      await status("ช่างที่พร้อมรับงาน", "done");
      await openSteps(); await guide.getByRole("button", { name: "เปิดวันและเวลาทำงาน", exact: true }).click();
      const now = new Date();
      const monday = new Date(now.getTime() + ((8 - now.getUTCDay()) % 7 || 7) * 86400000);
      await page.getByLabel("วันที่ดูคิว").fill(monday.toISOString().slice(0, 10));
      await page.getByLabel("บริการสำหรับดูคิว").selectOption(service.id);
      await preview.click();
      await page.getByText(/^09:30 ·/).waitFor();

      await must(owner, "PUT", "/api/storefront/settings", { enabled: true, signup_enabled: false, show_prices: true });
      await must(owner, "PUT", "/api/storefront/services/" + service.id, { visible: true, description: "", sort_order: 0 });
      await must(owner, "PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: false });
      await page.reload();
      await page.locator("#main[data-view=hours]").waitFor();
      await go(page, "ภาพรวม");
      await status("ตรวจหน้าร้านและเปิดรับจอง", "pending");
      const storefront = origin + "/s/" + owner.slug;
      const publicPage = async () => {
        const r = await fetch(storefront);
        assert.equal(r.status, 200);
        const body = await r.text();
        assert.ok(!body.includes("internal-staff@example.test"), "internal contact does not leak");
        return body;
      };
      const noContact = await publicPage();
      assert.ok(noContact.includes("ร้านนี้ยังไม่เผยแพร่ช่องทางติดต่อ") &&
        !noContact.includes("ติดต่อร้านโดยตรง") && !noContact.includes('id="store-signup"'));
      await must(owner, "PUT", "/api/branding", { display_name: "", contact_email: "public-contact@example.test" });
      const direct = await publicPage();
      assert.ok(direct.includes("public-contact@example.test") &&
        direct.includes("ติดต่อร้านโดยตรงเพื่อนัดหมาย") && !direct.includes('id="store-signup"'));

      await openSteps(); await guide.getByRole("button", { name: "เปิดตรวจหน้าร้านและเปิดรับจอง", exact: true }).click();
      await page.getByLabel("ให้ลูกค้าสมัครสมาชิกและจองเอง").check();
      await page.getByRole("button", { name: "บันทึกหน้าร้าน", exact: true }).click();
      await page.getByText("บันทึกหน้าร้านแล้ว", { exact: true }).waitFor();
      const online = await publicPage();
      // FF-V5-03: with the switch on, the storefront offers sign-up into a booking REQUEST that the shop confirms (never an instant booking)
      assert.ok(online.includes('id="store-signup"') && online.includes('data-booking="request"') && online.includes("สมัครและส่งคำขอจอง"));
      await page.reload();
      await page.locator("#main[data-view=storefront]").waitFor();
      await go(page, "ภาพรวม");
      await guide.locator('.setup-count[aria-label="ตั้งค่าแล้ว 6 จาก 6 ขั้นตอน"]').waitFor();
      assert.equal(await guide.getAttribute("open"), null);
      // the guide is a card, not a <details>; when complete its step list is collapsed behind "ดูทั้ง 6 ขั้นตอน"
      assert.equal(await guide.locator(".setup-toggle").getAttribute("aria-expanded"), "false");
      await guide.locator(".setup-toggle").click();
      assert.equal(await guide.locator('[data-setup-status="done"]').count(), 6);
      await shot(page, "onboarding-complete-" + width);
    }

    for (const plan of PLANS)
      await admin.query("INSERT INTO plans(code,name,features,limits,price_satang,self_service,active) VALUES($1,$2,$3,$4,$5,true,true)",
        [plan.code, plan.name, plan.features, plan.limits, plan.price_satang]);
    const free = await h.register("closure-package");
    await admin.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,period_start,period_end,activation_basis,activation_reason,activated_by,activated_at)
      SELECT $1,id,'ACTIVE',now()-interval '1 day',now()+interval '30 days','GRANT','synthetic closure fixture',$1,now() FROM plans WHERE code='free'`, [free.tenant_id]);
    assert.deepEqual(await must(free, "GET", "/api/inventory/items", undefined, 402), { error: "PLAN_FEATURE_REQUIRED", feature: "inventory" });
    const page = await session(free, 390);
    await go(page, "คลังและจัดซื้อ");
    const upgrade = page.locator('[data-access-state="plan"]');
    await upgrade.waitFor();
    assert.match(await upgrade.innerText(), /FindFix Business.*FindFix Team/);
    assert.ok(!(await upgrade.innerText()).includes("FindFix Free"));
    await shot(page, "package-restriction-390");
    await page.setViewportSize({ width: 1440, height: 900 });
    await shot(page, "package-restriction-1440");
    await upgrade.getByRole("button", { name: "ดูรายละเอียดแพ็กเกจ" }).click();
    await page.getByRole("heading", { name: "แพ็กเกจและการเรียกเก็บเงิน" }).waitFor();

    // Response fixtures exercise presentation only. The plan denial above uses the real entitlement and catalogue.
    for (const [code, http, state] of [["ROLE_FORBIDDEN", 403, "role"], ["INTERNAL_ERROR", 500, "error"]]) {
      await page.route("**/api/inventory/**", route => route.fulfill({ status: http, json: { error: code } }));
      await go(page, "คลังและจัดซื้อ");
      await page.locator(`[data-access-state="${state}"]`).waitFor();
      assert.equal(await upgrade.count(), 0);
      await page.unroute("**/api/inventory/**");
    }
    console.log("PASS real onboarding steps 4–6 and one technician; storefront contact matrix; governed plan and distinct failure states; 390/1440");
  } finally {
    await browser.close();
    await h.close();
    await admin.end();
  }
}).catch(error => { console.error(error.stack); process.exitCode = 1; });
