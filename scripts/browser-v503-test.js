"use strict";
// FF-V5-03 browser acceptance on a disposable database with SYNTHETIC data only: a customer's booking is a request the shop confirms.
// Customer (phone 390) sees "รอร้านยืนยัน" and the deadline; the shop (desktop 1440) finds it under "คำขอจองใหม่", proposes another time,
// accepts or declines with a reason; the customer accepts the proposed time in the app; the booking settings (automatic/manual assignment,
// response time) save; no page errors, no horizontal overflow.
const { chromium } = require("@playwright/test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { config } = require("../server/config");
const nav = require("./lib/nav");

let passed = 0;
const check = (name, ok, detail = "") => { assert.ok(ok, `${name} ${detail}`); passed++; console.log(`  ok  ${name}`); };
const day = (n) => new Date(Date.now() + n * 86400000 + 7 * 3600000).toISOString().slice(0, 10);
async function run() {
  process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
  const origin = config().origin;
  const dir = path.resolve(process.env.FF_EVIDENCE_DIR || "docs/evidence/v5-03");
  fs.mkdirSync(dir, { recursive: true });
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL }); await admin.connect();
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  const req = (m, p, b, s) => h.request(m, p, b, s, { "Idempotency-Key": crypto.randomUUID() });
  const must = async (m, p, b, s, st = 201) => { const r = await req(m, p, b, s); assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(r.data)}`); return r.data; };
  const until = async (sql, args, ok, label) => { for (let i = 0; i < 60; i++) { const row = (await admin.query(sql, args)).rows[0]; if (row && ok(row)) return row; await new Promise((r) => setTimeout(r, 250)); } throw new Error("timed out waiting for " + label); };
  const jobIs = (id, ok, label) => until("SELECT state,request_status,technician_id FROM jobs WHERE id=$1", [id], ok, label);
  const watch = (page) => { page.on("pageerror", (e) => errors.push(`${page.url()}: ${e.message}`)); return page; };
  const asUser = async (session, viewport) => {
    const ctx = await browser.newContext({ viewport, locale: "th-TH" });
    await ctx.addCookies([{ name: "ff_session", value: session.cookie.split("=")[1].split(";")[0], url: origin, httpOnly: true, sameSite: "Strict" }]);
    const page = watch(await ctx.newPage());
    await page.goto(origin + "/?login");
    return page;
  };
  try {
    await admin.query("DELETE FROM auth_limits");
    const owner = await h.register("v503");
    await must("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: false }, owner, 200);
    const svc = await must("POST", "/api/services", { name: "ล้างแอร์", price_satang: 60000, first_min: 60, additional_min: 30 }, owner);
    const branch = await must("POST", "/api/branches", { name: "สาขาหลัก", address: "Synthetic" }, owner);
    const tech = await h.invite(owner, "technician", "v503tech");
    await must("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1080, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner);
    const customer = await h.invite(owner, "customer", "v503cust");
    await must("POST", "/api/customer-profile", { name: "คุณลูกค้าทดสอบ" }, customer);
    const site = await must("POST", "/api/sites", { name: "บ้าน", address: "Synthetic" }, customer);
    const items = [{ service_id: svc.id, quantity: 1 }];
    const request = async (date, minute) => {
      const q = await must("POST", "/api/availability", { date, items }, customer);
      return must("POST", "/api/jobs", { date, minute: minute ?? q.slots[0].minute, site_id: site.id, items, quote_fingerprint: q.quote_fingerprint }, customer);
    };
    const r1 = await request(day(4), 600), r2 = await request(day(5), 600), r3 = await request(day(6), 600);
    check("a customer booking is created as a request (API)", [r1, r2, r3].every((r) => r.state === "REQUESTED"));

    // 1. Customer (phone): the request is visible as "รอร้านยืนยัน" with its deadline
    {
      const page = await asUser(customer, { width: 390, height: 844 });
      await nav.go(page, "งานบริการ");
      await page.locator(`[data-job="${r1.id}"]`).waitFor({ timeout: 20000 });
      check("390 customer: the request shows 'รอร้านยืนยัน'", (await page.locator(`[data-job="${r1.id}"]`).innerText()).includes("รอร้านยืนยัน"));
      await page.locator(`[data-job="${r1.id}"] button`, { hasText: "ดูงาน" }).click();
      await page.locator("[data-request='PENDING']").waitFor();
      check("390 customer: the job says the shop confirms and when", (await page.locator("[data-request='PENDING']").innerText()).includes("ร้านจะยืนยันภายใน"));
      check("390 customer: no confirm button for the customer", (await page.locator("dialog[open] button", { hasText: "ยืนยันคำขอ" }).count()) === 0);
      check("390 no horizontal overflow", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await page.screenshot({ path: path.join(dir, "customer-request-390.png"), fullPage: true });
      await page.context().close();
    }
    // 2. Shop (desktop): inbox, counter-proposal, acceptance with assignment, decline with a reason
    {
      const page = await asUser(owner, { width: 1440, height: 900 });
      await nav.go(page, "งานบริการ");
      const chip = page.locator(".chip-row button", { hasText: "คำขอจองใหม่" });
      await chip.waitFor({ timeout: 20000 });
      check("1440 shop: 'คำขอจองใหม่' lists the three requests", (await chip.innerText()).includes("3"));
      await chip.click();
      await page.screenshot({ path: path.join(dir, "shop-requests-1440.png"), fullPage: true });
      const open = async (id) => { await page.locator(`[data-job="${id}"] button`, { hasText: "ดูงาน" }).click(); await page.locator("dialog[open] [data-request]").waitFor(); };
      // counter-proposal on r1
      await open(r1.id);
      await page.locator("dialog[open] button", { hasText: "เสนอเวลาใหม่" }).click();
      const f = page.locator("dialog[open] form").last();
      await f.locator("[name=date]").fill(day(4));
      await f.locator("[name=time]").fill("14:00");
      await f.locator("[name=reason]").fill("ช่างว่างช่วงบ่าย");
      await f.locator("button[type=submit]").click();
      check("1440 shop: proposes another time (COUNTER_PROPOSED)", Boolean(await jobIs(r1.id, (j) => j.request_status === "COUNTER_PROPOSED", "counter")));
      await page.keyboard.press("Escape");
      // accept r2 with an explicit technician
      await page.goto(origin + "/?login"); await nav.go(page, "งานบริการ");
      await page.locator(`[data-job="${r2.id}"]`).waitFor();
      await open(r2.id);
      await page.locator("dialog[open] button", { hasText: "ยืนยันคำขอ" }).click();
      const af = page.locator("dialog[open] form").last();
      await af.locator("[name=assign]").selectOption(`tech:${tech.user_id}`);
      await page.screenshot({ path: path.join(dir, "shop-accept-1440.png") });
      await af.locator("button[type=submit]").click();
      const j2 = await jobIs(r2.id, (j) => j.state !== "REQUESTED", "accept");
      check("1440 shop: accepts and assigns the chosen technician", j2.state === "CONFIRMED" && j2.technician_id === tech.user_id && j2.request_status === "ACCEPTED", JSON.stringify(j2) + " tech " + tech.user_id);
      await page.keyboard.press("Escape");
      // decline r3 with a reason
      await page.goto(origin + "/?login"); await nav.go(page, "งานบริการ");
      await page.locator(`[data-job="${r3.id}"]`).waitFor();
      await open(r3.id);
      await page.locator("dialog[open] button", { hasText: "ปฏิเสธคำขอ" }).click();
      const df = page.locator("dialog[open] form").last();
      await df.locator("[name=reason]").fill("ทีมเต็มในวันนั้น");
      await df.locator("button[type=submit]").click();
      check("1440 shop: declines with a reason", Boolean(await jobIs(r3.id, (j) => j.request_status === "DECLINED", "decline")));
      await page.keyboard.press("Escape");
      // booking settings
      await page.goto(origin + "/?login"); await nav.go(page, "ตั้งค่ากิจการ");
      const tab = page.getByRole("tab", { name: /การรับจอง/ });
      if (await tab.count()) await tab.first().click();
      const ds = page.locator("[data-dispatch-settings]");
      await ds.waitFor({ timeout: 20000 });
      await ds.locator("input[value=MANUAL]").check();
      await ds.locator("[name=request_response_hours]").fill("12");
      await ds.locator("button[type=submit]").click();
      await until("SELECT dispatch_mode FROM tenants WHERE id=$1", [owner.tenant_id], (t) => t.dispatch_mode === "MANUAL", "settings");
      check("1440 shop: assignment mode and response time save", (await admin.query("SELECT request_response_hours FROM tenants WHERE id=$1", [owner.tenant_id])).rows[0].request_response_hours === 12);
      await page.screenshot({ path: path.join(dir, "shop-settings-1440.png"), fullPage: true });
      await page.context().close();
    }
    // 3. Customer answers the proposal; sees the decline reason
    {
      const page = await asUser(customer, { width: 390, height: 844 });
      await nav.go(page, "งานบริการ");
      await page.locator(`[data-job="${r1.id}"]`).waitFor({ timeout: 20000 });
      check("390 customer: the card says the shop proposed a new time", (await page.locator(`[data-job="${r1.id}"]`).innerText()).includes("ร้านเสนอเวลาใหม่"));
      await page.locator(`[data-job="${r1.id}"] button`, { hasText: "ดูงาน" }).click();
      await page.locator("[data-request='COUNTER_PROPOSED']").waitFor();
      await page.screenshot({ path: path.join(dir, "customer-counter-390.png"), fullPage: true });
      await page.locator("dialog[open] button", { hasText: "ยอมรับเวลาใหม่" }).click();
      const j1 = await jobIs(r1.id, (j) => j.state !== "REQUESTED", "answer");
      check("390 customer: accepting the proposed time confirms the booking; with manual assignment it waits for the shop to assign a team", j1.request_status === "ACCEPTED" && j1.state === "ADMIN_FALLBACK" && j1.technician_id === null, JSON.stringify(j1));
      await page.keyboard.press("Escape");
      await page.goto(origin + "/?login"); await nav.go(page, "งานบริการ");
      await page.locator(`[data-job="${r3.id}"]`).waitFor();
      await page.locator(`[data-job="${r3.id}"] button`, { hasText: "ดูงาน" }).click();
      await page.locator("[data-request='DECLINED']").waitFor();
      check("390 customer: sees the shop's reason for declining", (await page.locator("[data-request='DECLINED']").innerText()).includes("ทีมเต็มในวันนั้น"));
      await page.context().close();
    }
    check("no page errors", errors.length === 0, errors.join("; "));
  } finally {
    await browser.close(); await admin.end(); await h.close();
  }
  console.log(`FF-V5-03 browser PASS (${passed} checks)`);
}
withTestDatabase(run).catch((e) => { console.error(e); process.exit(1); });
