"use strict";
const { go } = require("./lib/nav.js");
// M01-R1 browser E2E: owner configures tenant-owned working hours and overtime in the real UI,
// backed by the real API and PostgreSQL; customer availability reflects the saved policy.
const { chromium } = require("@playwright/test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { config } = require("../server/config");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
function nextWeekday(target) {
  for (let i = 2; i < 10; i++) if (new Date(day(i)).getUTCDay() === target) return day(i);
}
async function run() {
  const origin = config().origin;
  const dir = path.resolve(process.env.FF_EVIDENCE_DIR || "docs/evidence/m01-r1");
  fs.mkdirSync(dir, { recursive: true });
  const h = await harness();
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  const previewResult = (page) => page.locator("#main div[aria-live=\"polite\"]");
  async function runPreview(page) {
    await page.getByRole("button", { name: "ตรวจคิวและงานที่ได้รับผลกระทบ" }).click();
    await page.waitForFunction(() => { const n = document.querySelector("#main div[aria-live=\"polite\"]"); const alert = [...document.querySelectorAll("#main p[role=alert]")].find(p => p.textContent.trim()); return (n && n.textContent && !n.textContent.includes("กำลังตรวจตาราง")) || Boolean(alert); });
    return previewResult(page).innerText();
  }
  try {
    const must = async (m, p, b, s, st) => {
      const r = await h.request(m, p, b, s);
      assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(r.data)}`);
      return r.data;
    };
    const owner = await h.register("hours");
    await must("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await must("POST", "/api/services", { name: "ล้างแอร์ 120 นาที", price_satang: 100000, first_min: 120, additional_min: 60 }, owner, 201);
    const branch = await must("POST", "/api/branches", { name: "สาขาหลัก", address: "ที่อยู่สังเคราะห์" }, owner, 201);
    const tech = await h.invite(owner, "technician", "hours-tech");
    await must("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 0, work_end: 1440, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner, 201);
    const customer = await h.invite(owner, "customer", "hours-customer");
    await must("POST", "/api/customer-profile", { name: "ลูกค้าทดสอบ" }, customer, 201);
    await must("POST", "/api/sites", { name: "บ้าน", address: "ที่อยู่สังเคราะห์" }, customer, 201);
    await must("POST", "/api/sites", { name: "อาคารสำนักงานสังเคราะห์ชั้นสิบสอง", address: "ซอยทดสอบยาวมากเลขที่999999หมู่บ้านสังเคราะห์ถนนตัวอย่างแขวงทดลองเขตจำลองกรุงเทพมหานคร10999" }, customer, 201);
    const monday = nextWeekday(1), tuesday = nextWeekday(2), wednesday = shift(tuesday, 1);

    for (const [vp, size] of [["desktop", { width: 1440, height: 1000 }], ["mobile", { width: 390, height: 844 }]]) {
      const ctx = await browser.newContext({ viewport: size, locale: "th-TH", timezoneId: "Asia/Bangkok" });
      await ctx.addCookies([{ name: "ff_session", value: owner.cookie.split("=")[1], url: origin, httpOnly: true, sameSite: "Strict" }]);
      const page = await ctx.newPage();
      page.on("pageerror", (e) => errors.push(vp + ": " + e.message));
      page.on("console", (m) => m.type() === "error" && errors.push(vp + ": " + m.text()));
      await page.goto(origin);
      await go(page, "ตั้งค่ากิจการ");
      // SYS-02: hours live in the booking section of business settings.
      await page.getByRole("tab", { name: "การรับจองและจัดคิว" }).click();
      await page.getByRole("button", { name: "แก้ไขที่ เวลาทำงานและการรับจอง" }).click();
      await page.getByRole("heading", { name: "เวลาทำงานและการรับจอง" }).waitFor();
      // SYS02-PX WP05: per-scope schedules, teams, OT policy and OT approval sit under "ตั้งค่าขั้นสูง" (stays open for this session).
      await page.locator("details.hours-advanced > summary").click();
      if (vp === "desktop") {
        // 1. Tenant weekday hours 09:00-18:00 regular + 18:00-20:00 overtime, copied to every weekday.
        await page.getByLabel("วันหรือข้อยกเว้น").selectOption("w1");
        await page.getByLabel("รูปแบบเวลา").selectOption("ranges");
        await page.getByLabel("เวลาปกติ เริ่ม 1").fill("09:00");
        await page.getByLabel("เวลาปกติ สิ้นสุด 1").fill("18:00");
        await page.getByRole("button", { name: "เพิ่มช่วง เวลาที่อนุญาต OT" }).click();
        await page.getByLabel("เวลาที่อนุญาต OT เริ่ม 1").fill("18:00");
        await page.getByLabel("เวลาที่อนุญาต OT สิ้นสุด 1").fill("20:00");
        for (const d of ["w0", "w2", "w3", "w4", "w5", "w6"]) {
          await page.getByLabel("วันหรือข้อยกเว้น").selectOption("w1");
          await page.getByLabel("คัดลอกไปวัน").selectOption(d);
          await page.getByRole("button", { name: "คัดลอกตาราง" }).click();
        }
        // 2. Overtime: finish-late allowed up to 120 minutes with a 300 baht after-hours fee.
        await page.getByLabel("ให้งานที่เริ่มในเวลาจบในช่วง OT").check();
        await page.getByLabel("OT สูงสุดต่องาน (นาที)").fill("120");
        await page.getByLabel("ค่าบริการนอกเวลา (บาทต่องาน)").fill("300");
        // 3. Save is impossible before an impact preview.
        assert.equal(await page.getByRole("button", { name: "บันทึกนโยบายที่ตรวจแล้ว" }).isDisabled(), true);
        await page.getByLabel("บริการสำหรับดูคิว").selectOption(svc.id);
        await page.getByLabel("วันที่ดูคิว").fill(monday);
        const previewText = await runPreview(page);
        assert.match(previewText, /ไม่มีงานเดิมที่ขัดกับตารางนี้/);
        assert.match(previewText, /17:30/);
        assert.doesNotMatch(previewText, /18:00/);
        await page.screenshot({ path: path.join(dir, "hours-preview-desktop.png"), fullPage: true });
        {
          const [response] = await Promise.all([
            page.waitForResponse((r) => r.url().endsWith("/api/scheduling-policy/save")),
            page.getByRole("button", { name: "บันทึกนโยบายที่ตรวจแล้ว" }).click(),
          ]);
          assert.equal(response.status(), 201, await response.text());
          await page.getByRole("heading", { name: "เวลาทำงานและการรับจอง" }).waitFor();
        }
        let saved = await must("GET", "/api/scheduling-policy", undefined, owner, 200);
        assert.equal(saved.version, 1);
        for (const d of ["w0", "w1", "w2", "w3", "w4", "w5", "w6"]) assert.deepEqual(saved.policy.layers.tenant[d], { regular: [[540, 1080]], overtime: [[1080, 1200]] });
        assert.deepEqual([saved.policy.ot.finish, saved.policy.ot.start, saved.policy.ot.max, saved.policy.ot.fee], [true, false, 120, 30000]);
        let slots = (await must("POST", "/api/availability", { date: monday, items: [{ service_id: svc.id, quantity: 1 }] }, customer, 201)).slots;
        assert.equal(slots[0].start, "09:00");
        assert.equal(slots.at(-1).start, "17:30");
        assert.equal(slots.at(-1).after_hours_satang, 30000);
        assert.equal(slots.find((s) => s.start === "16:00").after_hours_satang, undefined);
        // 4. Technician overnight shift on Tuesday 20:00-06:00 (end <= start means next day) as a technician layer.
        await page.getByLabel("ตารางของ").selectOption("tech:" + tech.user_id);
        await page.getByLabel("วันหรือข้อยกเว้น").selectOption("w2");
        await page.getByLabel("รูปแบบเวลา").selectOption("ranges");
        await page.getByLabel("เวลาปกติ เริ่ม 1").fill("20:00");
        await page.getByLabel("เวลาปกติ สิ้นสุด 1").fill("06:00");
        // Wednesday closed for this technician: only Tuesday night spill (00:00-06:00) remains.
        await page.getByLabel("วันหรือข้อยกเว้น").selectOption("w3");
        await page.getByLabel("รูปแบบเวลา").selectOption("closed");
        // Tenant Tuesday becomes 24h so the technician shift is the binding schedule.
        await page.getByLabel("ตารางของ").selectOption("tenant");
        for (const d of ["w2", "w3"]) {
          await page.getByLabel("วันหรือข้อยกเว้น").selectOption(d);
          await page.getByLabel("รูปแบบเวลา").selectOption("all");
        }
        // 5. Error state: an incomplete range is rejected by the server and explained in Thai.
        await page.getByLabel("วันหรือข้อยกเว้น").selectOption("w4");
        await page.getByLabel("เวลาปกติ สิ้นสุด 1").fill("");
        await runPreview(page);
        await page.getByText("ระบุเวลาเริ่มและสิ้นสุดให้ครบทุกช่วง").waitFor();
        assert.equal(await page.getByRole("button", { name: "บันทึกนโยบายที่ตรวจแล้ว" }).isDisabled(), true);
        await page.screenshot({ path: path.join(dir, "hours-validation-error-desktop.png"), fullPage: true });
        await page.getByLabel("เวลาปกติ สิ้นสุด 1").fill("18:00");
        assert.match(await runPreview(page), /ไม่มีงานเดิมที่ขัดกับตารางนี้/);
        {
          const [response] = await Promise.all([
            page.waitForResponse((r) => r.url().endsWith("/api/scheduling-policy/save")),
            page.getByRole("button", { name: "บันทึกนโยบายที่ตรวจแล้ว" }).click(),
          ]);
          assert.equal(response.status(), 201, await response.text());
          await page.getByRole("heading", { name: "เวลาทำงานและการรับจอง" }).waitFor();
        }
        saved = await must("GET", "/api/scheduling-policy", undefined, owner, 200);
        assert.equal(saved.version, 2);
        assert.deepEqual(saved.policy.layers["tech:" + tech.user_id].w2, { regular: [[1200, 1800]], overtime: [] });
        slots = (await must("POST", "/api/availability", { date: wednesday, items: [{ service_id: svc.id, quantity: 1 }] }, customer, 201)).slots.map((s) => s.start);
        assert.ok(slots.includes("04:00") && !slots.includes("04:30"), "Tuesday-night shift: last 120-min start 04:00 Wednesday: " + slots.slice(0, 10));
        assert.ok(!slots.includes("10:00"), "technician closed on Wednesday apart from the overnight spill");
        const tue = (await must("POST", "/api/availability", { date: tuesday, items: [{ service_id: svc.id, quantity: 1 }] }, customer, 201)).slots.map((s) => s.start);
        assert.ok(tue.includes("20:00") && !tue.includes("19:30"));
        // 6. Policy survives reload and is rendered from the database.
        await page.reload();
        await go(page, "ตั้งค่ากิจการ");
        await page.getByRole("tab", { name: "การรับจองและจัดคิว" }).click();
        await page.getByRole("button", { name: "แก้ไขที่ เวลาทำงานและการรับจอง" }).click();
        await page.locator("details.hours-advanced > summary").click(); // SYS02-PX WP05: advanced section after a reload
        await page.getByLabel("วันหรือข้อยกเว้น").selectOption("w1");
        assert.equal(await page.getByLabel("เวลาปกติ เริ่ม 1").inputValue(), "09:00");
        assert.equal(await page.getByLabel("ค่าบริการนอกเวลา (บาทต่องาน)").inputValue(), "300");
        await page.screenshot({ path: path.join(dir, "hours-desktop.png"), fullPage: true });
        // Sticky navigation stays pinned while the long settings page scrolls.
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        const navTop = await page.locator(".sidebar").evaluate((n) => n.getBoundingClientRect().top);
        assert.ok(Math.abs(navTop) < 1, "sidebar pinned at viewport top after scrolling: " + navTop);
        assert.equal(await page.locator("#main p.error:visible").count(), 0, "no empty error box");
        await page.screenshot({ path: path.join(dir, "hours-desktop-scrolled.png") });
        await page.evaluate(() => window.scrollTo(0, 0));
        async function previewAndSave() {
          assert.match(await runPreview(page), /ไม่มีงานเดิมที่ขัดกับตารางนี้/);
          const [response] = await Promise.all([
            page.waitForResponse((r) => r.url().endsWith("/api/scheduling-policy/save")),
            page.getByRole("button", { name: "บันทึกนโยบายที่ตรวจแล้ว" }).click(),
          ]);
          assert.equal(response.status(), 201, await response.text());
          await page.getByRole("heading", { name: "เวลาทำงานและการรับจอง" }).waitFor();
          return JSON.parse(await response.text());
        }
        const avail = async (date) => (await must("POST", "/api/availability", { date, items: [{ service_id: svc.id, quantity: 1 }] }, customer, 201)).slots;
        // 7. Technician scope explains where the base schedule comes from.
        await page.getByLabel("ตารางของ").selectOption("tech:" + tech.user_id);
        await page.getByText("ตารางพื้นฐานจากโปรไฟล์ช่าง").waitFor();
        await page.getByLabel("ตารางของ").selectOption("tenant");
        // 8. Team scheduling: create a team, add the technician, give the team Thursday hours.
        const thursday = nextWeekday(4);
        await page.getByLabel("ชื่อทีมใหม่").fill("ทีมเช้า");
        await page.getByRole("button", { name: "เพิ่มทีม", exact: true }).click();
        await page.locator("fieldset", { hasText: "ทีมเช้า" }).getByLabel("Synthetic technician").check();
        await page.getByLabel("ตารางของ").selectOption({ label: "ทีม · ทีมเช้า" });
        await page.getByLabel("วันหรือข้อยกเว้น").selectOption("w4");
        await page.getByLabel("รูปแบบเวลา").selectOption("ranges");
        await page.getByLabel("เวลาปกติ เริ่ม 1").fill("10:00");
        await page.getByLabel("เวลาปกติ สิ้นสุด 1").fill("14:00");
        await previewAndSave();
        saved = await must("GET", "/api/scheduling-policy", undefined, owner, 200);
        const [teamId, team] = Object.entries(saved.policy.teams)[0];
        assert.deepEqual([team.name, team.members], ["ทีมเช้า", [tech.user_id]]);
        assert.deepEqual(saved.policy.layers["team:" + teamId].w4, { regular: [[600, 840]], overtime: [] });
        assert.deepEqual((await avail(thursday)).map((x) => x.start), ["10:00", "10:30", "11:00", "11:30", "12:00"]);
        // 9. Overtime approval: require approval, the slot disappears until the owner approves in the UI.
        await page.getByLabel("ต้องอนุมัติ OT รายช่างและวันที่").check();
        await previewAndSave();
        assert.ok(!(await avail(monday)).some((x) => x.start === "17:00"), "unapproved OT slot hidden");
        await page.getByLabel("ช่างที่อนุมัติ OT").selectOption(tech.user_id);
        await page.getByLabel("วันที่อนุมัติ OT").fill(monday);
        await page.getByLabel("เหตุผลอนุมัติ").fill("งานล้นช่วงเย็น");
        const [approval] = await Promise.all([
          page.waitForResponse((r) => r.url().endsWith("/api/scheduling-policy/approve")),
          page.getByRole("button", { name: "อนุมัติ OT ตามนโยบายที่บันทึกแล้ว" }).click(),
        ]);
        assert.equal(approval.status(), 201, await approval.text());
        await page.getByText("บันทึกการอนุมัติแล้ว").waitFor();
        const approved = (await avail(monday)).find((x) => x.start === "17:00");
        assert.equal(approved?.after_hours_satang, 30000, "approved OT slot offered with the configured fee");
        await page.screenshot({ path: path.join(dir, "hours-team-approval-desktop.png"), fullPage: true });
        // 10. Safe recovery: the fee changes between slot selection and confirmation.
        const cctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "th-TH", timezoneId: "Asia/Bangkok" });
        await cctx.addCookies([{ name: "ff_session", value: customer.cookie.split("=")[1], url: origin, httpOnly: true, sameSite: "Strict" }]);
        const cpage = await cctx.newPage();
        cpage.on("pageerror", (e) => errors.push("customer: " + e.message));
        await cpage.goto(origin);
        await cpage.getByRole("navigation").getByRole("button", { name: "จองบริการ", exact: true }).click();
        await cpage.getByRole("button", { name: "ถัดไป: เลือกเวลา" }).click();
        await cpage.getByLabel("วันที่ต้องการรับบริการ", { exact: true }).fill(monday);
        await cpage.getByRole("button", { name: "ค้นหาเวลาว่าง" }).click();
        await cpage.getByRole("button", { name: "17:00", exact: true }).click();
        await cpage.getByRole("button", { name: "ถัดไป: ตรวจสอบ" }).click();
        await cpage.getByText("ค่าบริการนอกเวลา").first().waitFor();
        const jobsBefore = (await must("GET", "/api/jobs", undefined, customer, 200)).length;
        const current = await must("GET", "/api/scheduling-policy", undefined, owner, 200);
        const raised = { ...current.policy, ot: { ...current.policy.ot, fee: 45000 } };
        const prev = await must("POST", "/api/scheduling-policy/preview", { version: current.version, policy: raised }, owner, 201);
        await must("POST", "/api/scheduling-policy/save", { version: current.version, policy: raised, receipt: prev.receipt }, owner, 201);
        await cpage.getByRole("button", { name: "ยืนยันการจอง", exact: true }).click();
        await cpage.getByText("ระบบยังไม่เปลี่ยนราคา").waitFor();
        await cpage.getByRole("button", { name: "ค้นหาเวลาว่าง" }).waitFor();
        assert.equal((await must("GET", "/api/jobs", undefined, customer, 200)).length, jobsBefore, "no booking at a price the customer did not see");
        await cpage.screenshot({ path: path.join(dir, "customer-after-hours-recovery-mobile.png"), fullPage: true });
        await cctx.close();
      } else {
        await page.getByLabel("วันหรือข้อยกเว้น").selectOption("w1");
        await page.screenshot({ path: path.join(dir, "hours-mobile.png"), fullPage: true });
        // Responsive CRM tables (FF-REVIEW-001 P2-2): customers/locations must not overflow on a phone.
        await go(page, "ลูกค้าและสถานที่");
        // the customer workspace is list-detail: open each customer's locations until the synthetic site shows
        const rows = page.locator(".ld-row");
        await rows.first().waitFor();
        for (let i = 0, n = await rows.count(); i < n; i++) {
          await rows.nth(i).click();
          await page.getByRole("tab", { name: /สถานที่และอุปกรณ์/ }).click();
          if (await page.getByText("อาคารสำนักงานสังเคราะห์ชั้นสิบสอง").count()) break;
          if (await page.locator(".ld-back").isVisible()) await page.locator(".ld-back").click();
        }
        await page.getByText("อาคารสำนักงานสังเคราะห์ชั้นสิบสอง").first().waitFor();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, "CRM view overflows on mobile");
        await page.screenshot({ path: path.join(dir, "crm-mobile.png"), fullPage: true });
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      assert.equal(overflow, false, vp + " horizontal overflow on hours page");
      await ctx.close();
    }
    // Non-managers cannot open the page's data.
    const techCtx = await browser.newContext();
    await techCtx.addCookies([{ name: "ff_session", value: tech.cookie.split("=")[1], url: origin, httpOnly: true, sameSite: "Strict" }]);
    const r = await (await techCtx.newPage()).request.get(origin + "/api/scheduling-policy");
    assert.equal(r.status(), 403);
    await techCtx.close();
    assert.deepEqual(errors, []);
    console.log("PASS browser scheduling: UI hours/OT/fee/overnight/validation → preview → save → DB → customer availability; reload; desktop+mobile; non-manager 403; no console errors.");
  } catch (e) {
    const failures = path.resolve(process.env.FF_FAILURE_DIR || ".local/browser-failures");
    fs.mkdirSync(failures, { recursive: true });
    for (const c of browser.contexts()) for (const [i, p] of c.pages().entries()) await p.screenshot({ path: path.join(failures, `scheduling-failure-${i}.png`), fullPage: true }).catch(() => {});
    throw e;
  } finally {
    await browser.close();
    await h.close();
  }
}
function shift(d, n) {
  return new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
}
withTestDatabase(run).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
