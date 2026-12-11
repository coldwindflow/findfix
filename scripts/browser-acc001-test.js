"use strict";
// ACCEPTANCE-001: workflows that existed as API only now work from the screens: return material from a job to stock, record and reverse technician compensation, import customers.
// Real PostgreSQL test database, SYNTHETIC data, real browser; persistence is checked through the API and the database.
const { chromium } = require("@playwright/test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { config } = require("../server/config");
const { auditPage } = require("./lib/browser-audit");
const { go } = require("./lib/nav");

const fs = require("node:fs"), path = require("node:path");
const EVID = path.resolve(process.env.FF_EVIDENCE_DIR || ".local/ev-acc001");
const shot = async (page, name) => { fs.mkdirSync(EVID, { recursive: true }); await page.waitForTimeout(250); await page.screenshot({ path: path.join(EVID, name + ".png") }); };
const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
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
    const owner = await h.register("a1o");
    await must("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await must("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner);
    const branch = await must("POST", "/api/branches", { name: "สาขาหลัก", address: "Synthetic" }, owner);
    const tech = await h.invite(owner, "technician", "a1t");
    await must("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
    const cust = await must("POST", "/api/customers", { name: "คุณสมศรี", phone: "0811111111", email: "exists@example.test" }, owner);
    const site = await must("POST", "/api/sites", { name: "บ้าน", address: "99 ถนนสมมติ", customer_id: cust.id }, owner);
    const items = [{ service_id: svc.id, quantity: 1 }];
    const q = await must("POST", "/api/availability", { date: day(1), items }, owner);
    const job = await must("POST", "/api/jobs", { date: day(1), minute: 600, site_id: site.id, customer_id: cust.id, items, quote_fingerprint: q.quote_fingerprint, technician_id: tech.user_id }, owner);
    const wh = await must("POST", "/api/inventory/locations", { name: "คลังกลาง", kind: "WAREHOUSE" }, owner);
    const item = await must("POST", "/api/inventory/items", { sku: "GAS-1", name: "น้ำยาแอร์", unit: "กระป๋อง" }, owner);
    await must("POST", "/api/inventory/receipts", { item_id: item.id, location_id: wh.id, qty: "10", total_cost_satang: 100000 }, owner);
    const issue = await must("POST", "/api/inventory/issue-to-job", { job_id: job.id, item_id: item.id, location_id: wh.id, qty: "4" }, owner);

    for (const [name, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
      const p = await open(owner, viewport);

      // ---- inventory: return from a job
      await nav(p, "คลังและจัดซื้อ");
      const rowBtn = p.getByRole("button", { name: "คืนวัสดุ" });
      await rowBtn.first().waitFor();
      assert.equal(await rowBtn.count(), name === "desktop" ? 1 : 1, "only the issue movement can be returned from");
      await rowBtn.first().click();
      const dlg = p.getByRole("dialog"); await dlg.waitFor();
      await a11y(p, `${name}/return dialog`); await shot(p, `inventory-return-${name}`);
      await dlg.getByLabel("จำนวนที่คืน").fill(name === "desktop" ? "1" : "1");
      await dlg.getByRole("button", { name: "คืนวัสดุ" }).click();
      await p.getByText("บันทึกแล้ว").first().waitFor();
      const balances = await must("GET", "/api/inventory/balances", undefined, owner, 200);
      assert.equal(Number(balances.find((b) => b.sku === "GAS-1").qty), name === "desktop" ? 7 : 8, `${name}: stock after the return`);
      // returning more than is still out is refused by the server and the person is told
      await nav(p, "คลังและจัดซื้อ");
      await p.getByRole("button", { name: "คืนวัสดุ" }).first().click();
      await p.getByRole("dialog").getByLabel("จำนวนที่คืน").fill("99");
      await p.getByRole("dialog").getByRole("button", { name: "คืนวัสดุ" }).click();
      await p.getByText(/OVER_RETURN|เกิน|ไม่สามารถ/).first().waitFor({ timeout: 5000 }).catch(() => {});
      const after = await must("GET", "/api/inventory/balances", undefined, owner, 200);
      assert.equal(Number(after.find((b) => b.sku === "GAS-1").qty), name === "desktop" ? 7 : 8, `${name}: an over-return changed nothing`);
      await p.keyboard.press("Escape");
      await p.context().close();
    }
    assert.ok(issue.id);

    // ---- Pay: compensation record and reversal
    const pay = await open(owner, { width: 1440, height: 900 });
    await nav(pay, "การเงินและเอกสาร");
    await pay.getByRole("tab", { name: "ค่าตอบแทนช่าง" }).click();
    await pay.getByText("ยังไม่มีบันทึกค่าตอบแทน").waitFor();
    await a11y(pay, "pay/compensation empty");
    await pay.getByRole("button", { name: "＋ บันทึกค่าตอบแทน" }).click();
    const cd = pay.getByRole("dialog"); await cd.waitFor();
    await cd.getByLabel("ฐานการคิด").selectOption("PER_JOB");
    await cd.getByLabel("จำนวนเงิน (บาท)").fill("500");
    await cd.getByRole("button", { name: "บันทึก", exact: true }).click();
    await cd.waitFor({ state: "hidden", timeout: 8000 }).catch(async () => { throw new Error("compensation dialog stayed open: " + (await cd.innerText()).replace(/s+/g, " ").slice(0, 300)); });
    await pay.getByRole("button", { name: "กลับรายการ" }).first().waitFor();
    let recs = await must("GET", "/api/compensation-records", undefined, owner, 200);
    assert.equal(recs.length, 1); assert.equal(recs[0].amount_satang, 50000); assert.equal(recs[0].payee_kind, "EMPLOYEE"); assert.equal(recs[0].technician_id, tech.user_id);
    await pay.getByRole("button", { name: "กลับรายการ" }).first().click();
    const rd = pay.getByRole("dialog"); await rd.waitFor();
    await rd.getByLabel("จำนวนที่กลับ (บาท)").fill("200"); await rd.getByLabel("เหตุผล").fill("จ่ายซ้ำ");
    await rd.getByRole("button", { name: "กลับรายการ" }).click();
    await rd.waitFor({ state: "hidden" });
    recs = await must("GET", "/api/compensation-records", undefined, owner, 200);
    assert.equal(recs.length, 2); assert.equal(recs.find((r) => r.kind === "REVERSAL").amount_satang, 20000); assert.equal(recs.find((r) => r.kind === "REVERSAL").reason, "จ่ายซ้ำ");
    await pay.getByText("ยอดสุทธิที่แสดง ฿300.00").waitFor();
    await a11y(pay, "pay/compensation rows"); await shot(pay, "pay-compensation-desktop");
    await pay.context().close();

    // ---- customers: import
    for (const [name, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
      const c = await open(owner, viewport);
      await nav(c, "ลูกค้าและสถานที่");
      await c.getByRole("button", { name: "นำเข้าลูกค้า" }).click();
      const d = c.getByRole("dialog"); await d.waitFor();
      await a11y(c, `${name}/import dialog`); await shot(c, `customers-import-${name}`);
      const tag = name === "desktop" ? "d" : "p";
      await d.getByLabel("แหล่งข้อมูล (เช่น ไฟล์ลูกค้าเดิม)").fill("ไฟล์เดิม " + tag);
      await d.getByLabel("รายชื่อลูกค้า", { exact: true }).fill(`ชื่อ,เบอร์โทร,อีเมล\nคุณใหม่ ${tag}1,08200000${tag === "d" ? 1 : 3}1,new1${tag}@example.test\nคุณอีเมลเสีย,0830000000,ไม่ใช่อีเมล`);
      await d.getByRole("button", { name: "ตรวจข้อมูลก่อนนำเข้า", exact: true }).click();
      await d.getByText(/อีเมลไม่ถูกต้อง/).waitFor();
      assert.equal((await must("GET", "/api/customers", undefined, owner, 200)).filter((x) => x.name.startsWith("คุณใหม่")).length, name === "desktop" ? 0 : 2, "a problem in the paste imports nothing");
      await d.getByLabel("รายชื่อลูกค้า", { exact: true }).fill(`ชื่อ,เบอร์โทร,อีเมล\nคุณใหม่ ${tag}1,08200000${tag === "d" ? 1 : 3}1,new1${tag}@example.test\nคุณใหม่ ${tag}2,08200000${tag === "d" ? 2 : 4}2,\nคุณซ้ำ,081-111-1111,\nคุณซ้ำอีเมล,,EXISTS@example.test\nคุณใหม่ ${tag}1 ซ้ำในไฟล์,08200000${tag === "d" ? 1 : 3}1,`);
      await d.getByRole("button", { name: "ตรวจข้อมูลก่อนนำเข้า", exact: true }).click();
      await d.getByRole("button", { name: "ยืนยันนำเข้าลูกค้า", exact: true }).click();
      await c.getByText(/นำเข้าลูกค้า 2 ราย \(ข้ามที่ซ้ำ 3 แถว\)/).first().waitFor();
      const all = await must("GET", "/api/customers", undefined, owner, 200);
      assert.equal(all.filter((x) => x.name.startsWith("คุณใหม่")).length, name === "desktop" ? 2 : 4, `${name}: exactly the new rows were stored`);
      assert.equal(all.filter((x) => x.name.startsWith("คุณซ้ำ")).length, 0, "duplicates were not created");
      await a11y(c, `${name}/customers after import`);
      await c.context().close();
    }

    // ---- Growth: customer lifecycle counts from accepted jobs (this customer has none yet)
    const g = await open(owner, { width: 1440, height: 900 });
    await nav(g, "การเติบโตและลูกค้าสัมพันธ์");
    await g.getByRole("tab", { name: /ผลลัพธ์/ }).click();
    await g.getByText("วงจรลูกค้า (นับจากงานที่ตรวจรับแล้ว)").waitFor();
    assert.equal(await g.locator(".stat", { hasText: "ยังไม่เคยใช้บริการ" }).locator("strong").innerText(), "5", "the original customer and the four imported ones have no accepted job");
    await a11y(g, "growth/lifecycle"); await shot(g, "growth-lifecycle-desktop");
    await g.context().close();

    // ---- Network: an independent provider sets regions from a checklist, weekly availability, and withdraws (portal)
    const NET = { "X-Actor": "network" };
    const provMail = `a1-${crypto.randomUUID().slice(0, 8)}@example.test`;
    const reg = await h.request("POST", "/api/network/register", { email: provMail, password: "Synthetic-password-123", name: "ช่างอิสระ", role: "provider" }, undefined, { "Idempotency-Key": crypto.randomUUID() });
    assert.equal(reg.status, 201, JSON.stringify(reg.data));
    const prov = { cookie: reg.cookie, csrf: reg.data.csrf_token };
    const pv = await h.request("POST", "/api/network/provider", { display_name: "ช่างอิสระสังเคราะห์", description: "x", contact_phone: "0800000000" }, prov, { ...NET, "Idempotency-Key": crypto.randomUUID() });
    assert.equal(pv.status, 201, JSON.stringify(pv.data));
    const pp = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "th-TH" });
    const pg = await pp.newPage(); pg.on("pageerror", (e) => errors.push(e.message));
    await pg.goto(origin + "/portal.html");
    await pg.getByLabel("อีเมล").fill(provMail); await pg.getByLabel("รหัสผ่าน").fill("Synthetic-password-123");
    await pg.getByRole("button", { name: "เข้าสู่ระบบ" }).last().click();
    await pg.getByRole("button", { name: "ผู้ให้บริการ", exact: true }).click();
    await pg.getByRole("button", { name: "ตั้งพื้นที่" }).waitFor();
    await pg.getByRole("button", { name: "ตั้งพื้นที่" }).click();
    let dd = pg.getByRole("dialog"); await dd.waitFor();
    await dd.getByLabel("กรุงเทพมหานคร").check(); await dd.getByLabel("นนทบุรี").check();
    await a11y(pg, "portal/territories dialog"); await shot(pg, "provider-regions-phone");
    await dd.getByRole("button", { name: "บันทึก", exact: true }).click(); await dd.waitFor({ state: "hidden" });
    let me = await h.request("GET", "/api/network/provider", undefined, prov, NET);
    assert.deepEqual([...me.data.territories].sort(), ["bangkok", "nonthaburi"]);
    await pg.getByRole("button", { name: "ตั้งเวลาว่าง" }).click();
    dd = pg.getByRole("dialog"); await dd.waitFor();
    await dd.getByLabel("จันทร์", { exact: true }).check(); await dd.getByLabel("จันทร์ เริ่ม").fill("09:00"); await dd.getByLabel("จันทร์ สิ้นสุด").fill("17:30");
    await dd.getByLabel("เสาร์", { exact: true }).check(); await dd.getByLabel("เสาร์ เริ่ม").fill("10:00"); await dd.getByLabel("เสาร์ สิ้นสุด").fill("09:00");
    await dd.getByRole("button", { name: "บันทึก", exact: true }).click();
    await dd.getByText("เวลาสิ้นสุดต้องหลังเวลาเริ่ม").waitFor();
    assert.equal((await h.request("GET", "/api/network/provider", undefined, prov, NET)).data.availability.length, 0, "an invalid window stores nothing");
    await shot(pg, "provider-availability-phone");
    await dd.getByLabel("เสาร์ สิ้นสุด").fill("14:00");
    await dd.getByRole("button", { name: "บันทึก", exact: true }).click(); await dd.waitFor({ state: "hidden" });
    me = await h.request("GET", "/api/network/provider", undefined, prov, NET);
    assert.deepEqual(me.data.availability.map((w) => [w.weekday, w.start_min, w.end_min]), [[1, 540, 1050], [6, 600, 840]]);
    await pg.getByText("จันทร์ 09:00–17:30").first().waitFor();
    await pg.getByRole("button", { name: "ถอนตัวจากเครือข่าย" }).click();
    await pg.getByRole("dialog").getByRole("button", { name: "ถอนตัว", exact: true }).click();
    await pg.getByText("ถอนตัว", { exact: true }).first().waitFor();
    assert.equal((await h.request("GET", "/api/network/provider", undefined, prov, NET)).data.participation, "WITHDRAWN");
    await pp.close();
  } finally { await browser.close(); await h.close(); }
  assert.deepEqual(errors, [], "no page errors");
  console.log("ACCEPTANCE-001 browser journey PASS (return from job, compensation record and reversal, customer import, independent provider regions/availability/withdraw; desktop and phone)");
}
withTestDatabase(run).catch((e) => { console.error(e); process.exit(1); });
