"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("@playwright/test");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { go } = require("./lib/nav");

withTestDatabase(async () => {
  const h = await harness(), browser = await chromium.launch();
  const origin = process.env.APP_ORIGIN;
  const output = process.env.FF_EVIDENCE_DIR || path.resolve(".local/sys02-r3");
  fs.mkdirSync(output, { recursive: true });
  const must = async (who, method, url, body, status = 200) => {
    const r = await h.request(method, url, body, who);
    assert.equal(r.status, status, url + " " + JSON.stringify(r.data));
    return r.data;
  };
  try {
    for (const width of [390, 1440]) {
      const owner = await h.register("uat-r3-" + width);
      const ctx = await browser.newContext({ viewport: { width, height: 900 }, geolocation: { latitude: 13.719, longitude: 100.653, accuracy: 18 }, permissions: ["geolocation"] });
      await ctx.addCookies([{ name: "ff_session", value: owner.cookie.split("=")[1], url: origin }]);
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", err => errors.push(err.message));
      const shot = async name => {
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name);
        await page.screenshot({ path: path.join(output, name + "-" + width + ".png") });
      };
      await page.goto(origin + "/?login");
      const guide = page.locator(".setup-guide");
      // SYS02-PX-CLOSURE: the guide shows only the next step by default; a person opens the six-step list to reach any step.
      const openSteps = async () => { const t = guide.locator(".setup-toggle"); await t.waitFor(); if (await t.getAttribute("aria-expanded") === "false") await t.click(); };
      await openSteps();
      await guide.locator("[data-setup-status]").last().waitFor();
      assert.equal(await guide.locator("[data-setup-status]").count(), 6);
      await shot("dashboard");
      await guide.screenshot({ path: path.join(output, "setup-guide-" + width + ".png") });
      await openSteps(); await guide.getByRole("button", { name: "เปิดข้อมูลกิจการ", exact: true }).click();
      await page.locator(".settings-page details.set-more > summary").click(); // PX-V2: time zone and location sit under "เขตเวลาและตำแหน่งที่ตั้ง"
      await page.getByRole("button", { name: "ใช้ตำแหน่งปัจจุบัน", exact: true }).click();
      await page.getByText(/คลาดเคลื่อนประมาณ 18 เมตร/).waitFor();
      assert.equal(await page.getByText(/บางพลี/).count(), 0);
      assert.deepEqual(await must(owner, "GET", "/api/service-areas"), []);
      await shot("gps");
      if (width === 390) {
        const permissions = await ctx.newCDPSession(page);
        await ctx.clearPermissions();
        const { targetInfo } = await permissions.send("Target.getTargetInfo");
        await permissions.send("Browser.setPermission", { browserContextId: targetInfo.browserContextId, origin, permission: { name: "geolocation" }, setting: "denied" });
        await page.getByRole("button", { name: "ใช้ตำแหน่งปัจจุบัน", exact: true }).click();
        await page.getByText("ไม่ได้รับอนุญาตให้ใช้ตำแหน่ง เลือกที่อยู่ด้วยตนเองได้", { exact: true }).waitFor();
      }
      await page.getByRole("tab", { name: "พื้นที่ให้บริการ", exact: true }).click();
      await page.getByText("เพิ่มหลายพื้นที่พร้อมกัน", { exact: true }).click();
      await page.getByRole("button", { name: "เลือกทั้งกลุ่ม", exact: true }).click();
      await page.getByText("เลือก 50 เขตหรืออำเภอ", { exact: true }).waitFor();
      await page.getByRole("button", { name: "ตรวจรายการพื้นที่ที่เลือก", exact: true }).click();
      assert.deepEqual(await must(owner, "GET", "/api/service-areas"), []);
      await shot("bulk-review");
      let writes = 0;
      page.on("request", r => { if (r.method() === "PUT" && r.url().endsWith("/api/service-areas")) writes++; });
      await page.getByRole("button", { name: "ยืนยันเพิ่มพื้นที่", exact: true }).click();
      await page.getByText("บันทึกพื้นที่ให้บริการแล้ว", { exact: true }).waitFor();
      assert.equal(writes, 1);
      assert.equal((await must(owner, "GET", "/api/service-areas")).filter(r => r.active).length, 50);
      await go(page, "เวลาทำงานและการรับจอง"); // SYS02-PX-CLOSURE FIX 04: the queue preset lives on the one scheduling page
      const before = await must(owner, "GET", "/api/settings");
      await page.getByLabel("รูปแบบการจัดคิวแนะนำ").selectOption("60");
      assert.equal((await must(owner, "GET", "/api/settings")).version, before.version);
      await shot("queue-preset");
      await page.getByRole("button", { name: "บันทึกการจัดคิว", exact: true }).click();
      await page.getByText("บันทึกการจัดคิวแล้ว", { exact: true }).first().waitFor();
      const saved = await must(owner, "GET", "/api/settings");
      assert.deepEqual([saved.step_min, saved.buffer_min], [60, 60]);
      await go(page, "ภาพรวม");
      await openSteps();
      await guide.locator('[data-setup-status="done"]').filter({ hasText: "พื้นที่ให้บริการ" }).waitFor();
      await openSteps(); await guide.getByRole("button", { name: "เปิดตรวจหน้าร้านและเปิดรับจอง", exact: true }).click();
      await page.locator("[data-store-state=draft]").waitFor(); // FF-V5-02: draft / preview / publish wording
      assert.equal(await page.getByRole("link", { name: "เปิดหน้าร้านจริง" }).count(), 0);
      await must(owner, "PUT", "/api/storefront/settings", { enabled: true, signup_enabled: false, show_prices: true });
      await page.reload();
      await go(page, "หน้าร้านของฉัน");
      const url = await page.getByRole("link", { name: "เปิดหน้าร้านจริง" }).getAttribute("href");
      assert.equal((await page.request.get(url)).status(), 200);
      await shot("storefront");
      assert.deepEqual(errors, []);
      await ctx.close();
    }
    console.log("PASS UAT R3, persisted setup, preset, 50-area atomic submit, synthetic GPS, storefront and widths 390/1440");
  } finally { await browser.close(); await h.close(); }
}).catch(error => { console.error(error.stack); process.exitCode = 1; });
