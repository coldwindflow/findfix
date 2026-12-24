"use strict";
// FINDFIX-SYS02-PRODUCT-EXPERIENCE-001 browser acceptance: Business Command Center, plan-aware navigation, guided setup, settings,
// scheduling and service areas, on 390px and 1440px, for new / partial / operating / Free businesses and owner, accountant and dispatcher.
// Synthetic businesses only (scripts/lib/px-fixtures.js), built through the real APIs of a disposable database.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { Client } = require("pg");
const { chromium } = require("@playwright/test");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { buildFixtures } = require("./lib/px-fixtures");
const { go } = require("./lib/nav");

const results = [];
async function check(name, fn) {
  try { await fn(); results.push([name, true]); }
  catch (e) {
    const lines = e.message.split("\n");
    results.push([name, false, [lines[0], ...lines.filter((l) => l.includes("waiting for"))].slice(0, 3).join(" / ")]);
  }
}
const ok = (cond, msg) => { if (!cond) throw new Error(msg); };
// A generated pattern image for the signature upload (synthetic: never a real person's signature).
function syntheticPng(w, h) {
  const zlib = require("node:zlib");
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = table[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.alloc((w + 1) * h, 255); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (Math.abs(y - h / 2 - 12 * Math.sin(x / 9)) < 2) raw[y * (w + 1) + 1 + x] = 20;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

withTestDatabase(async () => {
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  admin.on("error", () => {});
  await admin.connect();
  const h = await harness();
  const origin = process.env.APP_ORIGIN;
  const out = process.env.FF_EVIDENCE_DIR || fs.mkdtempSync(path.join(os.tmpdir(), "ff-sys02px-"));
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  try {
    const f = await buildFixtures({ admin, h });
    for (const width of [390, 1440]) {
      const open = async (who) => {
        const ctx = await browser.newContext({ viewport: { width, height: 900 }, locale: "th-TH", timezoneId: "Asia/Bangkok" });
        await ctx.addCookies([{ name: "ff_session", value: who.cookie.split("=")[1], url: origin }]);
        const page = await ctx.newPage();
        const errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await page.goto(origin + "/?login");
        await page.getByRole("navigation", { name: "เมนูหลัก" }).first().waitFor();
        return { ctx, page, errors, shot: (name) => page.screenshot({ path: path.join(out, `${name}-${width}.png`), fullPage: true }) };
      };
      const text = async (page, sel) => (await page.locator(sel).first().innerText()).replace(/\s+/g, " ");
      const openBreakdown = async page => {
        const d = page.locator(".cc-breakdown");
        await d.waitFor({ state: "attached" });
        if (!await d.evaluate(node => node.open)) await d.locator(":scope > summary").click();
      };
      // PX-V2: removed areas fold away under their count; a person opens the fold to see or restore them
      const openRemoved = async (page) => { const d = page.locator("details.area-removed"); await d.waitFor({ state: "attached" }); if (!(await d.evaluate((n) => n.open))) await d.locator("summary").click(); };

      // ---------------- WP01 Business Command Center ----------------
      {
        const { ctx, page, errors, shot } = await open(f.ops);
        await check(`${width} WP01 operating owner: real income, cash, receivable and gross profit (not job value)`, async () => {
          await page.locator("[data-dashboard=operating]").waitFor();
          await page.locator("[data-kpi=net_revenue]").waitFor();
          ok((await text(page, "[data-kpi=net_revenue]")).includes("2,350.00"), "net revenue");
          ok((await text(page, "[data-kpi=cash]")).includes("1,100.00"), "cash received");
          ok((await text(page, "[data-kpi=receivable]")).includes("1,250.00"), "receivable");
          const gross = await text(page, "[data-kpi=gross_profit]");
          ok(gross.includes("730.00") && gross.includes("ยังไม่ใช่กำไรสุทธิ"), "gross profit labelled as gross");
          for (const k of ["direct_costs", "workforce", "partner", "commission"]) ok(await page.locator(`[data-kpi=${k}]`).count() === 1, k);
          ok(!(await page.locator("#main").innerText()).includes("มูลค่างานที่ลูกค้ายืนยัน"), "job value is not shown as money");
        });
        await check(`${width} WP01 chart and donut drawn from the same figures, with a table view`, async () => {
          await openBreakdown(page);
          ok(await page.locator(".cc-chart").count() === 1, "chart");
          ok(await page.locator(".cc-donut").count() === 1, "donut");
          await page.locator(".cc-table summary").click();
          ok((await text(page, ".cc-table")).includes("2,350.00"), "table view lists the day");
        });
        await shot("wp01-operating-owner");
        await check(`${width} PX-V2 period selector: last month has no activity: the figures are the backend zeros and the chart says why it is empty`, async () => {
          await page.locator("[data-period=last_month]").click();
          await page.locator("[data-money-empty]").waitFor();
          ok((await text(page, "[data-kpi=net_revenue]")).includes("0.00"), "zero revenue shown as returned");
          ok(await page.locator("svg.cc-chart").count() === 0, "no chart that suggests income");
          ok((await text(page, "[data-money-empty]")).includes("ยังไม่มีรายการในช่วงนี้"), "one short empty state");
          await page.locator("[data-period=this_month]").click();
          await page.locator("[data-kpi=net_revenue]").waitFor();
        });
        await check(`${width} WP01 custom period: an inverted range is refused by the API and explained`, async () => {
          await page.locator("[data-period=custom]").click();
          await page.getByLabel("ตั้งแต่วันที่").fill("2026-12-05");
          await page.getByLabel("ถึงวันที่").fill("2026-12-01");
          await page.locator(".cc-custom").getByRole("button", { name: "แสดง" }).click();
          await page.locator("[data-money-error=INVALID_PERIOD]").waitFor();
        });
        await check(`${width} WP01 failed load shows an error and a retry, never stale or zero figures`, async () => {
          await page.route("**/api/dashboard/money**", (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"INTERNAL_ERROR"}' }));
          await page.locator("[data-period=today]").click();
          await page.locator("[data-money-error]").waitFor();
          ok(await page.locator(".cc [data-kpi]").count() === 0, "no figures after a failure");
          await page.unroute("**/api/dashboard/money**");
          await page.locator(".cc-error").getByRole("button", { name: "ลองอีกครั้ง" }).click();
          await page.locator("[data-kpi=net_revenue]").waitFor();
        });
        await check(`${width} WP01 no script errors (owner)`, async () => ok(errors.length === 0, errors.join(" | ")));
        await ctx.close();
      }
      {
        const { ctx, page, shot } = await open(f.freebiz);
        await check(`${width} WP01 Free: income visible, profit locked with the plan that includes it (from /api/subscription)`, async () => {
          await page.locator("[data-kpi=net_revenue]").waitFor();
          ok((await text(page, "[data-kpi=net_revenue]")).includes("800.00"), "free revenue");
          ok((await text(page, "[data-kpi=cash]")).includes("500.00"), "free cash");
          ok(await page.locator("[data-kpi=gross_profit], [data-kpi=direct_costs], .cc-donut").count() === 0, "no profit figures on Free");
          const lock = page.locator(".cc [data-locked=profitability]");
          await lock.getByText("มีในแพ็กเกจ Business ขึ้นไป").waitFor();
          ok(await lock.evaluate((n) => n.closest(".cc-tiles") !== null), "premium entry sits in the figure row");
          ok(!/[0-9],[0-9]{3}.[0-9]{2}|฿/.test(await lock.innerText()), "no locked figure shown or hinted");
          ok(await lock.getByRole("button", { name: "ดูแพ็กเกจ" }).count() === 1, "owner can open plans");
        });
        await shot("wp01-free-owner");
        await ctx.close();
      }
      {
        const { ctx, page, shot } = await open(f.ops.accountant);
        await check(`${width} WP01 accountant: money overview without the job calendar`, async () => {
          await page.locator("[data-kpi=gross_profit]").waitFor();
          ok(await page.locator(".dash-board, [data-dashboard]").count() === 0, "no dispatch board for accountant");
        });
        await shot("wp01-accountant");
        await ctx.close();
      }
      {
        const { ctx, page } = await open(f.ops.dispatcher);
        await check(`${width} WP01 dispatcher: today's work and team, no money`, async () => {
          await page.locator("[data-dashboard=operating]").waitFor();
          await page.waitForTimeout(400);
          ok(await page.locator(".cc").count() === 0, "dispatcher sees no money panel");
        });
        await ctx.close();
      }
      {
        const { ctx, page, shot } = await open(f.fresh);
        await check(`${width} V5 new business: setup first, financial details available on demand`, async () => {
          await page.locator("[data-dashboard=new]").waitFor();
          await page.locator(".setup-guide[data-setup-state=incomplete]").waitFor();
          ok(await page.locator(".business-metrics").count() === 0, "no empty operations metrics");
          const order = await page.evaluate(() => { const y = (s) => document.querySelector(s)?.getBoundingClientRect().top ?? -1; return [y(".cc"), y(".setup-guide")]; });
          ok(order[1] >= 0 && order[1] < order[0] && order[1] < 900, `guide above the figures ${order}`);
          ok(await page.locator(".cc-compact").evaluate(n => !n.open), "money is folded");
          await page.locator(".cc-compact > summary").click();
          await page.locator("[data-kpi=net_revenue]").waitFor();
          ok(await page.locator(".setup-guide .setup-items").evaluate((n) => n.closest("[hidden]") !== null), "six steps folded by default");
          ok(await page.locator("[data-guide-close]").isVisible(), "visible close");
        });
        await shot("wp01-new");
        await ctx.close();
      }

      // ---------------- SYS02-PX-CLOSURE FIX 01: chart integrity ----------------
      const period = async (page, from, to) => {
        await page.locator("[data-period=custom]").click();
        await page.getByLabel("ตั้งแต่วันที่").fill(from);
        await page.getByLabel("ถึงวันที่").fill(to);
        await page.locator(".cc-custom").getByRole("button", { name: "แสดง" }).click();
        await page.locator(".cc-range").filter({ hasText: "เวลาตาม" }).waitFor();
        await page.waitForTimeout(300);
      };
      {
        const { ctx, page, shot } = await open(f.neg);
        await page.locator("[data-kpi=net_revenue]").waitFor();
        await period(page, f.neg.from, f.neg.to);
        await check(`${width} FIX 01 a refund-heavy day is drawn below a marked zero line, with a baht scale, and matches the table`, async () => {
          await openBreakdown(page);
          await page.locator("svg.cc-chart").waitFor();
          ok(await page.locator("svg.cc-chart rect[data-bar=cash][data-neg]").count() === 1, "one negative cash bar");
          ok(await page.locator("svg.cc-chart [data-tick='0']").count() === 1, "zero line labelled");
          ok((await page.locator("svg.cc-chart").evaluate((n) => n.textContent)).includes("−฿300"), "negative scale tick");
          ok((await text(page, ".cc-scale")).includes("หน่วย: บาท"), "unit stated");
          await page.locator(".cc-table summary").click();
          const rows = await page.locator(".cc-table tbody tr, .cc-table tr").allInnerTexts();
          ok(rows.some((r) => r.includes("300.00") && /-|−/.test(r)), rows.join(" | "));
          ok(rows.some((r) => r.includes("800.00")), "payment day");
        });
        await check(`${width} FIX 01 donut withheld while cost data is incomplete; gross profit says it uses recorded costs only`, async () => {
          ok(await page.locator(".cc-donut").count() === 0, "no donut");
          ok((await text(page, "[data-donut-hidden]")).includes("ยังมี 1 งานที่ไม่ได้บันทึกต้นทุน"), "reason given");
          ok((await text(page, "[data-kpi=gross_profit]")).includes("จากต้นทุนที่บันทึกแล้ว"), "tile wording");
          ok((await text(page, "[data-profit-basis]")).includes("ไม่ได้ยืนยันว่าต้นทุนครบทุกประเภท"), "basis footnote");
        });
        await shot("fix01-negative-chart");
        await ctx.close();
      }
      {
        const { ctx, page } = await open(f.ops);
        await page.locator("[data-kpi=net_revenue]").waitFor();
        const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
        await check(`${width} FIX 01 long ranges are grouped (week, month) so bars never overlap`, async () => {
          for (const [days, unit] of [[100, "week"], [200, "month"]]) {
            await period(page, day(-days), day(0));
            await openBreakdown(page);
            const chart = page.locator("svg.cc-chart");
            await chart.waitFor();
            ok(await chart.getAttribute("data-unit") === unit, `${days} days -> ${await chart.getAttribute("data-unit")}`);
            const bars = await chart.locator("rect[data-bar]").evaluateAll((rs) => rs.map((r) => [Number(r.getAttribute("x")), Number(r.getAttribute("width"))]).sort((a, b) => a[0] - b[0]));
            ok(bars.every(([x, w], i) => i === 0 || bars[i - 1][0] + bars[i - 1][1] <= x + 0.01), "no overlap");
          }
        });
        await ctx.close();
      }

      // ---------------- SYS02-PX-CLOSURE FIX 03: booking readiness only as far as the checks go ----------------
      if (width === 1440) {
        const rd = f.ready, send = (m, path, body) => h.request(m, path, body, rd, { "Idempotency-Key": require("node:crypto").randomUUID() });
        const policy = async (layer, key = "tenant") => {
          const cur = (await h.request("GET", "/api/scheduling-policy", undefined, rd)).data;
          const layers = { ...cur.policy.layers };
          if (layer === null) delete layers[key]; else layers[key] = layer;
          const next = { ...cur.policy, layers };
          const pre = await send("POST", "/api/scheduling-policy/preview", { version: cur.version, policy: next });
          const saved = await send("POST", "/api/scheduling-policy/save", { version: cur.version, policy: next, receipt: pre.data.receipt });
          if (saved.status >= 300) throw new Error("policy " + JSON.stringify(saved.data));
        };
        const ctx = await browser.newContext({ viewport: { width, height: 900 }, locale: "th-TH", timezoneId: "Asia/Bangkok" });
        await ctx.addCookies([{ name: "ff_session", value: rd.cookie.split("=")[1], url: origin }]);
        const page = await ctx.newPage();
        const line = async () => { await page.goto(origin + "/?login"); const tg = page.locator(".setup-toggle"); await tg.waitFor({ timeout: 20000 }); if (await tg.getAttribute("aria-expanded") === "false") await tg.click(); const l = page.locator("[data-booking-state]"); await l.waitFor({ timeout: 20000 }); return [await l.getAttribute("data-booking-state"), await l.getAttribute("data-booking-ready"), (await l.innerText()).replace(/\s+/g, " ")]; };
        await check(`${width} FIX 03 complete and bookable: a real free slot from the existing availability engine`, async () => {
          const [state, ready, t] = await line();
          ok(state === "slots" && ready === "true" && t.includes("พบคิวว่างจริง") && t.includes("ล้างแอร์ติดผนัง"), t);
        });
        await page.screenshot({ path: path.join(out, `fix03-ready-${width}.png`) });
        await check(`${width} FIX 03 readiness follows customer quotation and minimum quantity rules`, async () => {
          const endpoint = `/api/services/${rd.service.id}/requirements`;
          const price = { key: "area", label: "พื้นที่", kind: "NUMBER", required: true, min: 1, max: 500, affects: "PRICE" };
          const quantity = { key: "units", label: "จำนวน", kind: "NUMBER", required: true, min: 2, max: 3, affects: "QUANTITY" };
          const saveRequirements = async attributes => {
            const before = await h.request("GET", "/api/services", undefined, rd);
            const service = before.data.find(s => s.id === rd.service.id);
            const saved = await send("PUT", endpoint, { attributes, expected_hash: service.requirements_hash });
            ok(saved.status === 200, JSON.stringify(saved.data));
          };
          try {
            await saveRequirements([price]);
            const [quoteState, quoteReady, quoteText] = await line();
            ok(quoteState === "quote_required" && quoteReady === "false" && quoteText.includes("ต้องขอใบเสนอราคา"), quoteText);
            await saveRequirements([quantity]);
            const [quantityState, quantityReady, quantityText] = await line();
            ok(quantityState === "slots" && quantityReady === "true", quantityText);
          } finally { await saveRequirements([]); }
        });
        await check(`${width} FIX 03 technician does not take the published service -> not ready, says why`, async () => {
          const s2 = (await send("POST", "/api/services", { name: "ซ่อมตู้เย็น", price_satang: 90000, first_min: 60, additional_min: 30 })).data;
          await send("PUT", `/api/storefront/services/${rd.service.id}`, { visible: false, description: "", sort_order: 0 });
          await send("PUT", `/api/storefront/services/${s2.id}`, { visible: true, description: "", sort_order: 0 });
          const [state, ready, t] = await line();
          ok(state === "blocked" && ready === "false" && t.includes("ไม่มีช่างที่รับบริการที่แสดงบนหน้าร้าน"), t);
          await send("PUT", `/api/storefront/services/${s2.id}`, { visible: false, description: "", sort_order: 0 });
          await send("PUT", `/api/storefront/services/${rd.service.id}`, { visible: true, description: "", sort_order: 0 });
        });
        await check(`${width} FIX 03 settings complete but the technician has no free time -> "no free slot", never ready`, async () => {
          // the technician's own schedule (policy layer tech:<id>) leaves 30 minutes a day; the published service needs 60
          const techKey = "tech:" + rd.technician.user_id;
          await policy(Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => ["w" + d, { regular: [[480, 510]], overtime: [] }])), techKey);
          const [state, ready, t] = await line();
          ok(state === "no_slots" && ready === "false" && t.includes("ยังไม่พบคิวว่าง"), t);
          await policy(null, techKey);
        });
        await check(`${width} FIX 03 successful save invalidates a pending readiness probe`, async () => {
          await line();
          let resume, held;
          const gate = new Promise(resolve => { resume = resolve; });
          const captured = new Promise(resolve => { held = resolve; });
          const route = async request => {
            const response = await request.fetch();
            if ((await response.json()).slots?.length) { held(); await gate; }
            await request.fulfill({ response });
          };
          await page.route("**/api/storefront/*/availability", route);
          try {
            await page.evaluate(async () => {
              const entry = document.querySelector('script[type="module"]').src;
              const { loadSetupStatus } = await import(new URL("./business-setup.js", entry));
              document.dispatchEvent(new Event("ff:saved"));
              window.__pxReadiness = { loadSetupStatus, pending: loadSetupStatus() };
            });
            await Promise.race([captured, new Promise((_, reject) => setTimeout(() => reject(Error("probe was not received")), 8000))]);
            await policy(Object.fromEntries(Array.from({ length: 7 }, (_, d) => ["w" + d, { regular: [[0, 60]], overtime: [] }])));
            await page.evaluate(() => document.dispatchEvent(new Event("ff:saved")));
            resume();
            ok(await page.evaluate(async () => (await window.__pxReadiness.pending).booking.state) === "unknown", "stale response discarded");
            ok(await page.evaluate(async () => (await window.__pxReadiness.loadSetupStatus()).booking.state) === "no_slots", "a new request reflects saved hours");
          } finally {
            resume();
            await page.unroute("**/api/storefront/*/availability", route);
            await policy(null);
          }
        });
        await check(`${width} FIX 03 shop closed every day -> not ready`, async () => {
          await policy(Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => ["w" + d, { regular: [], overtime: [] }])));
          const [state, ready, t] = await line();
          ok(state === "blocked" && ready === "false" && t.includes("ปิดทุกวัน"), t);
        });
        await check(`${width} FIX 03 shop days and technician days never meet -> not ready`, async () => {
          await policy({ w0: { regular: [[480, 1020]], overtime: [] }, ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((d) => ["w" + d, { regular: [], overtime: [] }])) });
          const [state, ready, t] = await line();
          ok(state === "blocked" && ready === "false" && t.includes("วันทำงานของช่างไม่ตรงกับวันเปิดร้าน"), t);
        });
        await page.screenshot({ path: path.join(out, `fix03-mismatch-${width}.png`) });
        await ctx.close();
      }

      // ================= SYS02-PX-UAT-CLOSURE (Fix A–D) =================
      const unsavedDialog = (page) => page.locator("dialog[open][data-unsaved-dialog]");
      // ---- Fix A: after-sales partial entitlements
      {
        const { ctx, page, errors, shot } = await open(f.freebiz);
        await check(`${width} Fix A Free owner: after-sales opens, warranty works, only service reminders are locked with the plan from the catalogue`, async () => {
          await go(page, "หลังการขาย");
          await page.getByRole("heading", { name: "งานหลังการขาย", level: 1 }).waitFor();
          ok(await page.locator("[data-access-state]").count() === 0, "no whole-page plan block");
          ok(await page.locator(".tabbar [role=tab]", { hasText: "ใบรับประกัน" }).getAttribute("aria-selected") === "true", "warranty first");
          ok((await text(page, "#main")).includes("เรื่องแจ้งรับประกัน"), "warranty requests usable");
          await page.locator(".tabbar [role=tab]", { hasText: "รอบบริการ" }).click();
          const lock = page.locator("[data-locked=retention]").first();
          await lock.getByText("มีในแพ็กเกจ FindFix Business ขึ้นไป", { exact: false }).waitFor();
          ok(await lock.getByRole("button", { name: "ดูแพ็กเกจ" }).count() === 1, "owner can open plans");
          ok((await h.request("GET", "/api/retention/due?days=60", undefined, f.freebiz)).status === 402, "server still refuses retention");
          ok((await h.request("GET", "/api/warranty-requests", undefined, f.freebiz)).status === 200, "server allows warranty");
        });
        await shot("uat-A-free-after-sales");
        await check(`${width} Fix A no script errors (Free after-sales)`, async () => ok(errors.length === 0, errors.join(" | ")));
        await ctx.close();
      }
      {
        const { ctx, page } = await open(f.ops);
        await check(`${width} Fix A Business owner: service reminders work, nothing locked`, async () => {
          await go(page, "หลังการขาย");
          await page.locator(".tabbar [role=tab]", { hasText: "รอบบริการ" }).click();
          await page.getByText("บริการที่ใกล้ครบกำหนด (60 วัน)").first().waitFor();
          ok(await page.locator("[data-locked=retention]").count() === 0, "no lock on Business");
        });
        await ctx.close();
      }
      if (width === 1440) {
        const cust = await h.invite(f.freebiz, "customer", "px-uat-cust");
        await h.request("POST", "/api/customer-profile", { name: "ลูกค้าทดสอบ", phone: "000-000-7007" }, cust, { "Idempotency-Key": require("node:crypto").randomUUID() });
        const { ctx, page } = await open(cust);
        await check(`${width} Fix A customer of a Free shop: warranty page works, no plan sales pitch`, async () => {
          await go(page, "หลังการขาย");
          await page.getByRole("heading", { name: "การรับประกันและการเตือนบริการ", level: 1 }).waitFor();
          ok((await text(page, "#main")).includes("ร้านนี้ยังไม่ได้เปิดใช้ส่วนนี้"), "neutral sentence for reminders");
          ok(await page.getByRole("button", { name: "ดูแพ็กเกจ" }).count() === 0 && !(await text(page, "#main")).includes("FindFix Business"), "no upsell to customers");
        });
        await ctx.close();
      }
      // ---- Fix B: unsaved changes
      {
        const { ctx, page, shot } = await open(f.ops);
        const profileField = () => page.locator(".settings-page [name=email]");
        const toSettings = async () => { await go(page, "ตั้งค่ากิจการ"); await page.waitForFunction(() => !document.querySelector(".settings-page select[name=province_code]")?.disabled); };
        await toSettings();
        const saved = (await h.request("GET", "/api/business-profile", undefined, f.ops)).data.email;
        await check(`${width} Fix B leaving settings with an edit asks first; staying keeps the draft`, async () => {
          await profileField().fill("draft@example.test");
          await page.getByRole("navigation", { name: "เมนูหลัก" }).getByRole("button", { name: "ภาพรวม", exact: true }).click();
          await unsavedDialog(page).waitFor();
          ok((await unsavedDialog(page).innerText()).includes("คุณมีข้อมูลที่ยังไม่ได้บันทึก"), "plain question");
          await shot("uat-B-unsaved-dialog");
          await unsavedDialog(page).getByRole("button", { name: "กลับไปแก้ไขต่อ" }).click();
          ok(await profileField().inputValue() === "draft@example.test", "draft kept");
          ok(await page.locator(".settings-page").count() === 1, "still on settings");
        });
        await check(`${width} Fix B tab switch keeps the draft and does not ask`, async () => {
          await page.locator(".settings-page").getByRole("tab", { name: "พื้นที่ให้บริการ", exact: true }).click();
          ok(await unsavedDialog(page).count() === 0, "no question on tab switch");
          await page.locator(".settings-page").getByRole("tab", { name: "ข้อมูลกิจการ", exact: true }).click();
          ok(await profileField().inputValue() === "draft@example.test", "draft kept across tabs");
        });
        await check(`${width} Fix B failed save keeps the draft, shows the error, still guarded`, async () => {
          await page.route("**/api/business-profile", (r) => (r.request().method() === "PUT" ? r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"INTERNAL_ERROR"}' }) : r.continue()));
          await page.locator(".settings-page").getByRole("button", { name: "บันทึกข้อมูลกิจการ" }).click();
          await page.locator(".settings-page form [role=alert]").filter({ hasText: /./ }).first().waitFor();
          ok(await profileField().inputValue() === "draft@example.test", "draft kept");
          ok(await page.getByText("บันทึกข้อมูลกิจการแล้ว").count() === 0, "no success shown");
          await page.unroute("**/api/business-profile");
          await page.getByRole("navigation", { name: "เมนูหลัก" }).getByRole("button", { name: "ภาพรวม", exact: true }).click();
          await unsavedDialog(page).waitFor();
          await unsavedDialog(page).getByRole("button", { name: "กลับไปแก้ไขต่อ" }).click();
        });
        await check(`${width} Fix B reload or closing the tab is protected by the browser prompt`, async () => {
          let kind = null;
          page.once("dialog", async (d) => { kind = d.type(); await d.dismiss(); });
          await page.reload({ timeout: 3000 }).catch(() => {});
          ok(kind === "beforeunload", "beforeunload prompt: " + kind);
          ok(await profileField().inputValue() === "draft@example.test", "draft still on screen");
        });
        await check(`${width} Fix B leaving without saving discards on request; the server value is unchanged`, async () => {
          await page.getByRole("navigation", { name: "เมนูหลัก" }).getByRole("button", { name: "ภาพรวม", exact: true }).click();
          await unsavedDialog(page).getByRole("button", { name: "ออกจากหน้าโดยไม่บันทึก" }).click();
          await page.locator("[data-dashboard]").waitFor();
          ok(await unsavedDialog(page).count() === 0, "one question only");
          ok((await h.request("GET", "/api/business-profile", undefined, f.ops)).data.email === saved, "nothing auto-saved");
          await toSettings();
          ok(await profileField().inputValue() === saved, "draft gone after discarding");
        });
        await check(`${width} Fix B after a confirmed save, leaving does not ask`, async () => {
          await profileField().fill("saved@example.test");
          await page.locator(".settings-page").getByRole("button", { name: "บันทึกข้อมูลกิจการ" }).click();
          await page.getByText("บันทึกข้อมูลกิจการแล้ว").first().waitFor();
          await page.getByRole("navigation", { name: "เมนูหลัก" }).getByRole("button", { name: "ภาพรวม", exact: true }).click();
          await page.locator("[data-dashboard]").waitFor();
          ok(await unsavedDialog(page).count() === 0, "no needless warning");
        });
        await check(`${width} Fix B working hours: viewing another day is not an edit; a policy edit is guarded`, async () => {
          await go(page, "เวลาทำงานและการรับจอง");
          await page.getByLabel("วันหรือข้อยกเว้น").selectOption("w2");
          await go(page, "ภาพรวม");
          ok(await unsavedDialog(page).count() === 0, "browsing asks nothing");
          await go(page, "เวลาทำงานและการรับจอง");
          await page.getByLabel("วันหรือข้อยกเว้น").selectOption("w1");
          await page.getByLabel("รูปแบบเวลา").selectOption("closed");
          await page.getByRole("navigation", { name: "เมนูหลัก" }).getByRole("button", { name: "ภาพรวม", exact: true }).click().catch(() => {});
          if (width < 720) await page.getByRole("navigation", { name: "เมนูหลัก" }).getByRole("button", { name: "ภาพรวม", exact: true }).click().catch(() => {});
          await unsavedDialog(page).waitFor();
          await unsavedDialog(page).getByRole("button", { name: "ออกจากหน้าโดยไม่บันทึก" }).click();
          await page.locator("[data-dashboard]").waitFor();
        });
        await check(`${width} Fix B areas: an unconfirmed pick is guarded; switching an area (saved at once) is not`, async () => {
          await toSettings();
          await page.locator(".settings-page").getByRole("tab", { name: "พื้นที่ให้บริการ", exact: true }).click();
          const row = page.locator(".area-active [data-area='1009']");
          await row.locator("input[type=checkbox]").uncheck();
          await openRemoved(page);
          await page.locator(".area-removed [data-area='1009']").waitFor();
          await page.locator(".area-removed [data-area='1009']").getByRole("button", { name: "เปิดใช้อีกครั้ง" }).click();
          await page.locator(".area-active [data-area='1009']").waitFor();
          await go(page, "ภาพรวม");
          ok(await unsavedDialog(page).count() === 0, "immediate saves leave no draft");
          await toSettings();
          await page.locator(".settings-page").getByRole("tab", { name: "พื้นที่ให้บริการ", exact: true }).click();
          await page.locator(".area-add select[name=province_code]").selectOption("12");
          await page.getByRole("navigation", { name: "เมนูหลัก" }).getByRole("button", { name: "ภาพรวม", exact: true }).click().catch(() => {});
          await unsavedDialog(page).waitFor();
          await unsavedDialog(page).getByRole("button", { name: "ออกจากหน้าโดยไม่บันทึก" }).click();
        });
        await ctx.close();
      }
      if (width === 1440) {
        await admin.query("DELETE FROM auth_limits");
        const pick = await h.request("POST", "/api/login", { email: f.switcher.email, password: f.switcher.password });
        const slugB = pick.data.tenants.find((t) => t.name === f.switcher.paidName).slug;
        const inB = await h.request("POST", "/api/login", { email: f.switcher.email, password: f.switcher.password, slug: slugB });
        const { ctx, page } = await open({ cookie: inB.cookie });
        await check(`${width} Fix B switching business with a draft asks first; staying keeps business and draft`, async () => {
          await go(page, "ตั้งค่ากิจการ");
          await page.waitForFunction(() => !document.querySelector(".settings-page select[name=province_code]")?.disabled);
          await page.locator(".settings-page [name=email]").fill("draft-b@example.test");
          await page.locator(".profile-btn:visible").first().click();
          await page.locator("dialog[open] .biz-item", { hasText: f.switcher.freeName }).click();
          await unsavedDialog(page).waitFor();
          await unsavedDialog(page).getByRole("button", { name: "กลับไปแก้ไขต่อ" }).click();
          ok(await page.locator("dialog[open] .biz-step").count() === 0, "no password step after staying");
          await page.keyboard.press("Escape");
          ok((await page.locator(".tenant-name").innerText()) === f.switcher.paidName, "still business B");
          ok(await page.locator(".settings-page [name=email]").inputValue() === "draft-b@example.test", "draft kept");
        });
        await ctx.close();
      }
      if (width === 1440) {
        // B1: the draft stays protected until the switch or sign-out really happened
        await admin.query("DELETE FROM auth_limits");
        const pick = await h.request("POST", "/api/login", { email: f.switcher.email, password: f.switcher.password });
        const slugB = pick.data.tenants.find((t) => t.name === f.switcher.paidName).slug;
        const inB = await h.request("POST", "/api/login", { email: f.switcher.email, password: f.switcher.password, slug: slugB });
        const { ctx, page } = await open({ cookie: inB.cookie });
        const field = () => page.locator(".settings-page [name=email]");
        const menuLeave = async () => { await page.getByRole("navigation", { name: "เมนูหลัก" }).getByRole("button", { name: "ภาพรวม", exact: true }).click(); await unsavedDialog(page).waitFor(); await unsavedDialog(page).getByRole("button", { name: "กลับไปแก้ไขต่อ" }).click(); };
        const startSwitch = async () => {
          await page.locator(".profile-btn:visible").first().click();
          await page.locator("dialog[open] .biz-item", { hasText: f.switcher.freeName }).click();
          await unsavedDialog(page).waitFor();
          await unsavedDialog(page).getByRole("button", { name: "ออกจากหน้าโดยไม่บันทึก" }).click();
          await page.locator("dialog[open] .biz-step").waitFor();
        };
        const closeAccount = async () => { await page.keyboard.press("Escape"); await page.waitForFunction(() => !document.querySelector("dialog[open]")); };
        await go(page, "ตั้งค่ากิจการ");
        await page.waitForFunction(() => !document.querySelector(".settings-page select[name=province_code]")?.disabled);
        await field().fill("draft-safe@example.test");
        await check(`${width} B1 cancelling the password step keeps the draft protected`, async () => {
          await startSwitch();
          await page.locator("dialog[open] .biz-step").getByRole("button", { name: "ยกเลิก" }).click();
          await closeAccount();
          await menuLeave();
          ok(await field().inputValue() === "draft-safe@example.test", "draft kept and still guarded");
        });
        await check(`${width} B1 a wrong password keeps the draft protected`, async () => {
          await admin.query("DELETE FROM auth_limits");
          await startSwitch();
          await page.locator("dialog[open] .biz-step [name=password]").fill("wrong-password-123");
          await page.locator("dialog[open] .biz-step").getByRole("button", { name: "สลับไปกิจการนี้" }).click();
          await page.waitForSelector("dialog[open] .biz-error:not([hidden])");
          await closeAccount();
          ok((await page.locator(".tenant-name").innerText()) === f.switcher.paidName, "still business B");
          await menuLeave();
        });
        await check(`${width} B1 a failed switch request keeps the draft protected`, async () => {
          await admin.query("DELETE FROM auth_limits");
          await page.route("**/api/session/switch", (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"INTERNAL_ERROR"}' }));
          await startSwitch();
          await page.locator("dialog[open] .biz-step [name=password]").fill(f.switcher.password);
          await page.locator("dialog[open] .biz-step").getByRole("button", { name: "สลับไปกิจการนี้" }).click();
          await page.waitForSelector("dialog[open] .biz-error:not([hidden])");
          await page.unroute("**/api/session/switch");
          await closeAccount();
          await menuLeave();
        });
        await check(`${width} B1 a failed sign-out keeps the draft protected`, async () => {
          await page.route("**/api/logout", (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"INTERNAL_ERROR"}' }));
          await page.getByRole("button", { name: "ออกจากระบบ" }).filter({ visible: true }).first().click();
          await unsavedDialog(page).waitFor();
          await unsavedDialog(page).getByRole("button", { name: "ออกจากหน้าโดยไม่บันทึก" }).click();
          await page.waitForTimeout(800);
          await page.unroute("**/api/logout");
          ok(await page.locator(".settings-page").count() === 1, "still signed in on the page");
          await menuLeave();
          ok(await field().inputValue() === "draft-safe@example.test", "draft kept");
        });
        await check(`${width} B1 a successful switch asks once and lands in the other business`, async () => {
          await admin.query("DELETE FROM auth_limits");
          await startSwitch();
          await page.locator("dialog[open] .biz-step [name=password]").fill(f.switcher.password);
          await page.locator("dialog[open] .biz-step").getByRole("button", { name: "สลับไปกิจการนี้" }).click();
          await page.waitForFunction((name) => !document.querySelector("dialog[open]") && document.querySelector(".tenant-name")?.textContent === name, f.switcher.freeName);
          await page.waitForTimeout(400);
          ok(await unsavedDialog(page).count() === 0, "no second warning");
        });
        await ctx.close();
      }
      // ---- Fix C: first job without an eligible technician
      {
        const { ctx, page, shot } = await open(f.notech);
        await check(`${width} Fix C first job without a technician says what to do and opens the right page`, async () => {
          await page.getByRole("button", { name: /สร้างงาน$/ }).filter({ visible: true }).first().click();
          await page.getByRole("button", { name: "ถัดไป: เลือกเวลา" }).click();
          await page.locator(".date-chip").nth(1).click();
          const help = page.locator("[data-noslot=no-technician]");
          await help.waitFor();
          ok(!(await help.innerText()).includes("ติดต่อผู้ดูแลกิจการ"), "never tells the owner to contact the owner");
          await shot("uat-C-first-job-help");
          await help.getByRole("button", { name: "ไปที่ทีมช่าง" }).click();
          await page.getByRole("heading", { name: "ทีมช่าง", level: 1 }).waitFor({ timeout: 15000 }).catch(() => page.locator("#main[data-view=team]").waitFor());
          ok(await page.locator("#main").getAttribute("data-view") === "team", "team page");
        });
        await check(`${width} Fix C coming back keeps the job draft; one search checks the queue again`, async () => {
          await go(page, "ภาพรวม");
          await page.getByRole("button", { name: /สร้างงาน$/ }).filter({ visible: true }).first().click();
          await page.locator("[data-draft-resumed]").waitFor();
          ok(await page.locator("[data-noslot]").count() === 0, "no stale result is shown before a new search");
          await page.getByRole("button", { name: "ค้นหาเวลาว่าง" }).click();
          await page.locator("[data-noslot]:not([data-noslot=checking])").waitFor();
          ok(await page.locator(".date-chip[aria-pressed=true]").count() === 1, "chosen date kept");
        });
        await ctx.close();
      }
      if (width === 1440) {
        await check(`${width} Fix C/C1 named causes only when proven (no technician for the service, shop closed); otherwise the neutral message`, async () => {
          const o = f.ready, send = (m, p2, b) => h.request(m, p2, b, o, { "Idempotency-Key": require("node:crypto").randomUUID() });
          const policyLayers = async (layers) => {
            const cur = (await h.request("GET", "/api/scheduling-policy", undefined, o)).data;
            const next = { ...cur.policy, layers: { ...cur.policy.layers, ...layers } };
            for (const [k, v] of Object.entries(layers)) if (v === null) delete next.layers[k];
            const pre = await send("POST", "/api/scheduling-policy/preview", { version: cur.version, policy: next });
            const saved = await send("POST", "/api/scheduling-policy/save", { version: cur.version, policy: next, receipt: pre.data.receipt });
            if (saved.status >= 300) throw new Error("policy " + JSON.stringify(saved.data));
          };
          const ctx = await browser.newContext({ viewport: { width, height: 900 }, locale: "th-TH", timezoneId: "Asia/Bangkok" });
          await ctx.addCookies([{ name: "ff_session", value: o.cookie.split("=")[1], url: origin }]);
          const page = await ctx.newPage(); await page.goto(origin + "/?login"); await page.getByRole("navigation", { name: "เมนูหลัก" }).first().waitFor();
          const dayIndex = (wd) => [...Array(14).keys()].find((i) => i > 0 && new Date(Date.now() + i * 86400000).toLocaleDateString("en-US", { timeZone: "Asia/Bangkok", weekday: "short" }) === wd);
          const cause = async (serviceName, chip) => {
            await go(page, "ภาพรวม");
            await page.getByRole("button", { name: /สร้างงาน$/ }).filter({ visible: true }).first().click();
            await page.locator("#main .form-actions").first().waitFor();
            const back = page.locator("#main .form-actions").getByRole("button", { name: "ย้อนกลับ", exact: true });
            if (await back.count()) await back.click(); // a restored draft starts on step 2: go back to choose the service
            const sel = page.locator("#main select").filter({ has: page.locator(`option:text-is("${serviceName}")`) }).first();
            await sel.selectOption({ label: serviceName }, { timeout: 8000 }).catch(async (e) => { throw new Error("options: " + JSON.stringify(await page.locator("#main select").evaluateAll((ss) => ss.map((x) => [...x.options].map((o) => o.text)))) + " stage: " + (await page.locator("#main .booking-steps, #main [aria-current=step]").allInnerTexts()).join("/")); });
            await page.getByRole("button", { name: "ถัดไป: เลือกเวลา" }).click();
            await page.locator(".date-chip").nth(chip).click();
            const n = page.locator("[data-noslot]:not([data-noslot=checking])");
            await n.waitFor({ timeout: 15000 });
            return n.getAttribute("data-noslot");
          };
          await send("POST", "/api/services", { name: "ล้างเครื่องซักผ้า", price_satang: 50000, first_min: 60, additional_min: 30 });
          ok(await cause("ล้างเครื่องซักผ้า", 1) === "no-service-technician", "technician does not take this service");
          // the shop (from the readiness checks above) is open on Sundays only; the technician works Monday–Saturday
          ok(await cause("ล้างแอร์ติดผนัง", dayIndex("Mon")) === "shop-closed", "shop closed on Monday");
          // C1: whether anybody can work that day also depends on daily schedules, leave, branches and policies: not claimed, neutral message
          ok(await cause("ล้างแอร์ติดผนัง", dayIndex("Sun")) === "unknown", "no claim about who works on Sunday");
          ok((await text(page, "[data-noslot=unknown]")).includes("ไม่พบช่วงเวลาที่รองรับงานนี้ในวันที่เลือก ลองเลือกวันอื่น หรือตรวจตารางงานและการตั้งค่าทีมช่าง"), "agreed neutral wording");
          // open every day again; the technician's own schedule leaves 30 minutes a day for a 60-minute service: really no room
          await policyLayers({ tenant: {}, ["tech:" + o.technician.user_id]: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => ["w" + d, { regular: [[480, 510]], overtime: [] }])) });
          ok(await cause("ล้างแอร์ติดผนัง", dayIndex("Tue")) === "unknown", "no 'full' claim: the reason is not provable here");
          await policyLayers({ ["tech:" + o.technician.user_id]: null });
          await ctx.close();
        });
      }
      // ---- Fix D
      if (width === 390) {
        const { ctx, page, shot } = await open(f.ops);
        await check(`${width} Fix D3 compact check/save bar: one row, keeps both actions and the state, leaves the content visible`, async () => {
          await go(page, "เวลาทำงานและการรับจอง");
          await page.getByLabel("วันหรือข้อยกเว้น").selectOption("w1");
          await page.getByLabel("รูปแบบเวลา").selectOption("ranges");
          const bar = page.locator(".hours-actions"), b = await bar.boundingBox();
          ok(b.height <= 0.1 * 844, `bar ${Math.round(b.height)}px`);
          ok(await bar.getByRole("button", { name: "ตรวจคิวและงานที่ได้รับผลกระทบ" }).isVisible() && await bar.getByRole("button", { name: "บันทึกนโยบายที่ตรวจแล้ว" }).isVisible(), "both actions, full accessible names");
          const btns = await bar.locator(".btn").evaluateAll((bs) => bs.map((x) => x.getBoundingClientRect().height));
          ok(btns.every((hgt) => hgt >= 44), "touch targets");
          ok((await text(page, "[data-hours-state]")).includes("ยังไม่บันทึก"), "state shown");
          await shot("uat-D3-bar");
          await page.getByLabel("รูปแบบเวลา").selectOption("inherit");
        });
        await check(`${width} Fix D1 booking on/off status and shortcut on the scheduling page`, async () => {
          const card = page.locator("[data-booking-controls]");
          ok((await card.innerText()).includes("รับจองล่วงหน้า เปิด"), "status from the backend");
          await card.getByRole("button", { name: "เปิด / ปิดการรับจอง" }).click();
          if (await unsavedDialog(page).count()) await unsavedDialog(page).getByRole("button", { name: "ออกจากหน้าโดยไม่บันทึก" }).click();
          await page.locator("[data-setting=scheduled_enabled]").waitFor();
          ok(await page.locator(".settings-page [role=tab][aria-selected=true]").innerText() === "การรับจองและจัดคิว", "lands on the switches");
        });
        await ctx.close();
      }
      if (width === 1440) {
        const ctx = await browser.newContext({ viewport: { width: 894, height: 900 }, locale: "th-TH" });
        await ctx.addCookies([{ name: "ff_session", value: f.freebiz.cookie.split("=")[1], url: origin }]);
        const page = await ctx.newPage(); await page.goto(origin + "/?login"); await page.locator("nav.nav[data-plan-access=ok]").first().waitFor();
        await check("894 Fix D2 sidebar: menu names and plan badges are fully readable, groups kept", async () => {
          const bad = await page.locator(".sidebar nav.nav button").evaluateAll((bs) => bs.filter((b) => {
            const r = b.getBoundingClientRect(); return [...b.querySelectorAll(".nav-label, .nav-lock")].some((n) => { const q = n.getBoundingClientRect(); return q.right > r.right + 0.5 || q.left < r.left - 0.5 || n.scrollWidth > n.clientWidth + 1; });
          }).map((b) => b.textContent));
          ok(bad.length === 0, "clipped: " + bad.join(" | "));
          ok(await page.locator(".sidebar .nav-caption", { hasText: "เครื่องมือเพิ่มเติม" }).count() === 1, "groups kept");
          ok((await page.locator(".workspace-tag").innerText()) === "กิจการ", "workspace label no longer reads like a plan");
        });
        await page.locator(".sidebar nav.nav").evaluate((n) => { n.scrollTop = n.scrollHeight; n.closest(".sidebar").scrollTop = 1e6; });
        await page.locator(".sidebar").screenshot({ path: path.join(out, "uat-D2-sidebar-894.png") });
        await ctx.close();
      }
      {
        const r = await h.register(`px-uat-d4-${width}`);
        const { ctx, page } = await open(r);
        await check(`${width} Fix D4 one progress display while the guide leads a settings step`, async () => {
          await page.locator(".setup-go").click();
          await page.locator(".setup-bar[data-setup-bar=profile]").waitFor();
          await page.waitForTimeout(600);
          ok(await page.locator(".settings-progress").count() === 0, "settings progress card hidden under the guide bar");
          ok((await text(page, ".setup-bar")).includes("ขั้นตอนที่ 1/6"), "guide bar keeps the step");
        });
        await ctx.close();
      }
      // ---------------- WP02 plan-aware navigation ----------------
      const navReady = (page) => page.locator("nav.nav[data-plan-access=ok]").first().waitFor({ timeout: 15000 });
      const described = (loc) => loc.evaluate((b) => (b.getAttribute("aria-describedby") || "").split(" ").map((id) => document.getElementById(id)?.textContent || "").join(" "));
      {
        const { ctx, page, shot } = await open(f.freebiz);
        await navReady(page);
        if (width >= 1024) {
          await check(`${width} V5 Free owner: Upgrade Discovery follows daily groups in the same scroll region`, async () => {
            const nav = page.locator(".sidebar nav.nav");
            for (const k of ["inventory", "analytics", "growth", "branches", "b2b"]) ok(await nav.locator(`[data-nav=${k}]`).count() === 0, `${k} not in the daily groups`);
            for (const k of ["storefront", "claims", "network", "finance", "service"]) ok(await nav.locator(`[data-nav=${k}]`).count() === 1, `${k} is in Free`);
            for (const [cap, keys] of [["งานประจำวัน", ["dashboard", "booking"]], ["ลูกค้าและบริการ", ["catalog", "storefront"]], ["การเงินและเอกสาร", ["finance"]], ["ตั้งค่ากิจการ", ["settings", "hours"]], ["หลังการขาย", ["service"]]])
              for (const k of keys) ok(await nav.locator(".nav-group", { has: page.locator(".nav-caption", { hasText: cap }) }).locator(`[data-nav=${k}]`).count() === 1, `${k} in ${cap}`);
            ok((await nav.locator("[data-nav=booking]").innerText()).includes("สร้างงาน"), "create job is a daily entry");
            const card = page.locator(".sidebar .upgrade-card");
            ok(await card.isVisible(), "upgrade card visible");
            ok(await card.evaluate(n => n.parentElement.matches("nav.nav") && n.previousElementSibling.matches(".nav-group")), "inside the menu, after workflows");
            const items = await card.locator("[data-upgrade]").evaluateAll((n) => n.map((b) => b.dataset.upgrade));
            ok(JSON.stringify(items) === JSON.stringify(["profitability", "inventory", "retention"]), `most useful first: ${items}`);
            ok(await card.getByRole("button", { name: "คลังและจัดซื้อ", exact: true }).count() === 1, "named like its page");
            ok((await described(card.locator("[data-upgrade=inventory]"))).includes("ต้องใช้แพ็กเกจ Business"), "plan is named");
            await card.getByRole("button", { name: /ดูทั้งหมด/ }).click();
            const dialog = page.getByRole("dialog");
            ok(await dialog.locator("[data-upgrade=multi_branch]").count() === 1 && (await dialog.locator("[data-upgrade=multi_branch] .upgrade-plan").innerText()).includes("Team"), "Team feature with its plan");
            ok(await dialog.locator("[data-upgrade=b2b_contracts]").count() === 0, "nothing offered that no self-service plan includes");
            ok((await dialog.locator("[data-upgrade=inventory] small").innerText()).length > 10, "one-line business benefit");
            await page.screenshot({ path: path.join(out, `v2-upgrade-dialog-${width}.png`) });
            await dialog.getByRole("button", { name: "ปิด" }).first().click().catch(() => page.keyboard.press("Escape"));
          });
          await page.locator(".sidebar").screenshot({ path: path.join(out, `wp02-menu-free-top-${width}.png`) });
        } else {
          await check(`${width} V5 Free owner (phone): everyday tools precede Upgrade Discovery`, async () => {
            await page.getByRole("navigation", { name: "เมนูหลัก" }).getByRole("button", { name: "เพิ่มเติม", exact: true }).click();
            const sheet = page.getByRole("dialog");
            ok(await sheet.locator("details.more-locked").count() === 0, "no collapsed upgrade row");
            const section = sheet.locator(".upgrade-section");
            ok(await section.isVisible(), "upgrade section visible at once");
            const upgrade = await section.boundingBox(), group = await sheet.locator(".more-sheet section").first().boundingBox();
            ok(upgrade.y > group.y, "daily groups come first");
            ok(await section.locator("[data-upgrade]:visible").count() === 4, "four most useful");
            ok((await section.locator("[data-upgrade=profitability] .upgrade-plan").innerText()).includes("Business"), "plan badge");
            ok((await section.locator("[data-upgrade=profitability] small").innerText()).length > 10, "benefit");
            await section.getByRole("button", { name: /ดูอีก/ }).click();
            ok(await section.locator("[data-upgrade]:visible").count() > 4, "the rest one tap away");
            ok(await sheet.locator("[data-more=inventory]").count() === 0, "locked pages not mixed into the groups");
            await page.screenshot({ path: path.join(out, `wp02-menu-free-${width}.png`) });
            await section.locator("[data-upgrade=inventory]").click();
          });
        }
        await check(`${width} WP02 a locked page explains the plan (enforced by the API, not only hidden)`, async () => {
          if (width >= 1024) await page.locator(".sidebar .upgrade-card [data-upgrade=inventory]").click();
          await page.locator("[data-access-state=plan]").waitFor();
          ok((await text(page, "[data-access-state=plan]")).includes("FindFix Business"), "names the plan");
        });
        await check(`${width} WP02 mixed page Finance: the profit tab is marked and shows income only`, async () => {
          await go(page, "การเงินและเอกสาร");
          const tab = page.getByRole("tab", { name: "ต้นทุนและกำไร 🔒" });
          await tab.click();
          await page.locator("[data-profit-locked]").waitFor();
          ok(await page.locator("[data-gross]").count() === 0, "no gross profit block");
        });
        await check(`${width} WP02 mixed page Notifications: inbox works, only channel settings are locked`, async () => {
          await go(page, "การแจ้งเตือน");
          await page.locator("[data-locked=notification_settings]").waitFor();
          ok(await page.getByText("กล่องข้อความของฉัน").count() === 1, "inbox still shown");
        });
        await shot("wp02-notifications-free");
        await ctx.close();
      }
      {
        const { ctx, page } = await open(f.ops);
        await navReady(page);
        await check(`${width} WP02 Business owner: Business features open, Team features locked`, async () => {
          const nav = page.locator(width >= 1024 ? ".sidebar nav.nav" : "nav.nav");
          if (width >= 1024) {
            for (const k of ["inventory", "analytics", "growth", "insights"]) ok(await nav.locator(`[data-nav=${k}]`).count() === 1, `${k} open`);
            ok(await nav.locator("[data-nav=branches]").count() === 0, "branches not in the daily groups");
            ok((await described(page.locator(".sidebar .upgrade-card [data-upgrade=multi_branch]"))).includes("Team"), "branches offered with Team");
            ok(await page.locator(".sidebar .upgrade-card [data-upgrade=profitability], .sidebar .upgrade-card [data-upgrade=inventory]").count() === 0, "features the plan has are never offered");
          } else {
            await nav.getByRole("button", { name: "เพิ่มเติม", exact: true }).click();
            const sheet = page.getByRole("dialog");
            ok(await sheet.locator("[data-more=inventory]").count() === 1, "inventory open");
            ok((await sheet.locator(".upgrade-section [data-upgrade=workforce_skills] .upgrade-plan").innerText()).includes("Team"), "workforce needs Team");
            ok(await sheet.locator("[data-upgrade=inventory]").count() === 0, "inventory not offered");
          }
        });
        await ctx.close();
      }
      for (const [who, role] of [[f.ops.dispatcher, "dispatcher"], [f.ops.accountant, "accountant"]]) {
        const { ctx, page } = await open(who);
        await navReady(page);
        await check(`${width} WP02 ${role}: no upsell (locked pages are not offered to a role that cannot buy)`, async () => {
          ok(await page.locator("nav.nav [data-locked]").count() === 0, "no locked items in the menu");
          ok(await page.locator("[data-upgrade]").count() === 0, "no Upgrade Discovery for a role that cannot buy");
          if (role === "dispatcher") ok(await page.locator("nav.nav [data-nav=branches], nav.nav [data-nav=workforce]").count() === 0, "Team pages not listed");
          if (role === "accountant") ok(await page.locator("nav.nav [data-nav=inventory]").count() === 1, "paid page included in the plan stays");
        });
        await ctx.close();
      }
      {
        // A UI switch ends the session it came from, so each width signs in again (API) and lands in business B (Business plan).
        await admin.query("DELETE FROM auth_limits");
        const pick = await h.request("POST", "/api/login", { email: f.switcher.email, password: f.switcher.password });
        const slugB = pick.data.tenants.find((t) => t.name === f.switcher.paidName).slug;
        const inB = await h.request("POST", "/api/login", { email: f.switcher.email, password: f.switcher.password, slug: slugB });
        const { ctx, page } = await open({ cookie: inB.cookie });
        await navReady(page);
        await check(`${width} WP02 business switch re-reads plan rights (Business -> Free)`, async () => {
          const sidebar = width >= 1024;
          if (sidebar) ok(await page.locator(".sidebar [data-nav=inventory]").count() === 1, "B (Business) has inventory");
          await page.locator(sidebar ? ".profile-btn:visible" : ".account-btn:visible").first().click();
          await page.locator("dialog[open] .biz-item", { hasText: f.switcher.freeName }).click();
          await page.locator("dialog[open] .biz-step [name=password]").fill(f.switcher.password);
          await page.locator("dialog[open] .biz-step").getByRole("button", { name: "สลับไปกิจการนี้" }).click();
          await page.waitForFunction((name) => !document.querySelector("dialog[open]") && document.querySelector(".tenant-name")?.textContent === name, f.switcher.freeName); // the shell of business A, not the closing B
          await navReady(page);
          if (sidebar) ok(await page.locator(".sidebar [data-nav=inventory]").count() === 0 && await page.locator(".sidebar .upgrade-card [data-upgrade=inventory]").count() === 1, "A (Free): inventory offered as an upgrade");
          else {
            await page.getByRole("navigation", { name: "เมนูหลัก" }).getByRole("button", { name: "เพิ่มเติม", exact: true }).click();
            ok(await page.getByRole("dialog").locator(".upgrade-section [data-upgrade=inventory]").count() === 1, "A (Free) offers inventory as an upgrade");
          }
        });
        await ctx.close();
      }
      {
        const ctx = await browser.newContext({ viewport: { width, height: 900 }, locale: "th-TH" });
        await ctx.addCookies([{ name: "ff_session", value: f.freebiz.cookie.split("=")[1], url: origin }]);
        const page = await ctx.newPage();
        await page.route("**/api/entitlements", (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"INTERNAL_ERROR"}' }));
        await page.goto(origin + "/?login");
        await check(`${width} WP02 entitlements unavailable: no guessed locks, the API still refuses the paid page`, async () => {
          await page.locator("nav.nav[data-plan-access=failed]").first().waitFor({ timeout: 15000 });
          ok(await page.locator("nav.nav [data-locked], [data-upgrade]").count() === 0, "no locks or offers guessed");
          await page.evaluate(async () => (await import(document.querySelector("script[type=module]").src)).navigate("inventory"));
          await page.locator("[data-access-state=plan]").waitFor();
        });
        await ctx.close();
      }

      // ---------------- WP03 guided setup wizard ----------------
      {
        await admin.query("DELETE FROM auth_limits");
        const reg = await h.request("POST", "/api/register", { email: `px-wizard-${width}-${f.tag}@example.test`, password: f.password, name: "เจ้าของร้าน", tenant_name: `ร้านทดลองคู่มือ ${width}` }, undefined, { "Idempotency-Key": require("node:crypto").randomUUID() });
        const { ctx, page, errors, shot } = await open({ cookie: reg.cookie });
        const wizard = page.locator(".setup-wizard");
        const bar = (key) => page.locator(`.setup-bar[data-setup-bar=${key}]`);
        const barButton = (name) => page.locator(".setup-bar, .setup-foot").getByRole("button", { name, exact: true });
        const dashboard = async () => { await go(page, "ภาพรวม"); await wizard.locator(".setup-count").waitFor(); };
        await check(`${width} WP03 new business: prominent guide (not a details element), progress 0/6, next step highlighted, booking readiness separate`, async () => {
          await wizard.locator(".setup-count").waitFor();
          ok(await page.locator("details.setup-guide").count() === 0, "not a <details>");
          ok((await text(page, ".setup-count")).trim() === "0/6" && (await wizard.locator(".setup-count").getAttribute("aria-label")) === "ตั้งค่าแล้ว 0 จาก 6 ขั้นตอน", "0/6");
          ok(await page.locator(".setup-progress[aria-valuenow='0']").count() === 1, "progressbar");
          ok(await wizard.locator("li.is-next[data-step=profile][aria-current=step]").count() === 1, "profile is next");
          ok(await wizard.locator("[data-booking-ready=false]").count() === 1, "booking readiness kept apart, in the detail");
          ok(await wizard.getByRole("button", { name: "เริ่มตั้งค่า" }).count() === 1, "start button");
        });
        await check(`${width} FIX 02 compact guide: progress, only the next step, one primary action; all six on request (remembered)`, async () => {
          ok(await page.locator("#setup-steps").evaluate((n) => n.hidden), "step list collapsed by default");
          ok(await wizard.locator(".btn.primary").count() === 1, "one primary action");
          ok((await text(page, ".setup-next")).includes("ขั้นต่อไป · 1/6") && (await text(page, ".setup-next")).includes("ข้อมูลกิจการ"), "next step");
          ok(await page.evaluate(() => !document.querySelector(".setup-wizard").innerHTML.includes("gradient") && !getComputedStyle(document.querySelector(".setup-progress > span")).backgroundImage.includes("gradient")), "solid progress bar");
          await wizard.locator(".setup-toggle").click();
          ok(await wizard.locator(".setup-items li:visible").count() === 6, "six steps on request");
          await page.reload();
          await wizard.locator(".setup-count").waitFor();
          ok(!(await page.locator("#setup-steps").evaluate((n) => n.hidden)), "choice remembered");
          await wizard.locator(".setup-toggle").click();
          ok(await page.locator("#setup-steps").evaluate((n) => n.hidden), "collapsed again");
          const h0 = await wizard.boundingBox();
          ok(h0.height < (width < 720 ? 700 : 420), "card height " + Math.round(h0.height));
        });
        await shot("wp03-start");
        await check(`${width} WP03 "บันทึกและถัดไป" never advances on unsaved or incomplete data`, async () => {
          await wizard.getByRole("button", { name: "เริ่มตั้งค่า" }).click();
          await bar("profile").waitFor();
          ok((await text(page, ".setup-bar")).includes("ขั้นตอนที่ 1/6"), "step 1 of 6");
          ok(await page.locator(".setup-bar").evaluate((n) => getComputedStyle(n).position) === "static", "not sticky over the form");
          const foot = await page.locator(".setup-foot").boundingBox(), form = await page.locator(".settings-page form").first().boundingBox();
          ok(foot.y > form.y, "back / skip / save-and-next at the end of the page");
          await barButton("บันทึกและถัดไป").click();
          await page.locator(".setup-bar-msg", { hasText: "ขั้นนี้ยังไม่ครบตามข้อมูลที่บันทึกไว้" }).waitFor();
          ok(await bar("profile").count() === 1, "still on profile");
        });
        await check(`${width} WP03 invalid input: the form's own error shows, the guide does not move on`, async () => {
          await page.waitForFunction(() => !document.querySelector(".settings-page select[name=province_code]")?.disabled);
          await page.locator(".settings-page [name=email]").fill("ไม่ใช่อีเมล");
          await barButton("บันทึกและถัดไป").click();
          await page.locator(".setup-bar-msg", { hasText: "ยังบันทึกไม่สำเร็จ" }).waitFor();
          ok(await page.locator(".settings-page .field-err").count() >= 1, "field error under the input");
          ok(await bar("profile").count() === 1, "still on profile");
        });
        await shot("wp03-invalid");
        await check(`${width} WP03 failed save (server error): no success, stays on the step`, async () => {
          await page.route("**/api/business-profile", (r) => (r.request().method() === "PUT" ? r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"INTERNAL_ERROR"}' }) : r.continue()));
          await page.locator(".settings-page [name=email]").fill("shop@example.test");
          await barButton("บันทึกและถัดไป").click();
          await page.locator(".setup-bar-msg", { hasText: "ยังบันทึกไม่สำเร็จ" }).waitFor();
          ok(await bar("profile").count() === 1, "still on profile");
          await page.unroute("**/api/business-profile");
        });
        await check(`${width} WP03 unsaved changes: leaving asks first; "กลับไปบันทึก" keeps the edit`, async () => {
          await barButton("ข้ามไว้ก่อน").click();
          const dlg = page.getByRole("dialog", { name: "คุณมีข้อมูลที่ยังไม่ได้บันทึก" });
          await dlg.waitFor();
          await dlg.getByRole("button", { name: "กลับไปแก้ไขต่อ" }).click();
          ok(await bar("profile").count() === 1, "still on profile");
          ok(await page.locator(".settings-page [name=email]").inputValue() === "shop@example.test", "edit kept");
        });
        await check(`${width} WP03 save: the guide submits the page's form, waits for the API, then moves to step 2`, async () => {
          await barButton("บันทึกและถัดไป").click();
          await bar("areas").waitFor({ timeout: 20000 });
          const saved = (await h.request("GET", "/api/business-profile", undefined, { cookie: reg.cookie, csrf: reg.data.csrf_token })).data;
          ok(saved.email === "shop@example.test", "saved on the server");
        });
        await shot("wp03-step2");
        await check(`${width} WP03 back returns to the previous step`, async () => {
          await barButton("ย้อนกลับ").click();
          await bar("profile").waitFor();
          await go(page, "ภาพรวม");
        });
        await check(`${width} WP03 resume after reload: progress 1/6 from the backend and "ทำต่อ"`, async () => {
          await page.reload();
          await wizard.locator(".setup-count").waitFor();
          ok((await text(page, ".setup-count")).trim() === "1/6", "1/6");
          const resume = wizard.locator(".setup-go");
          ok((await resume.innerText()).startsWith("ทำต่อ"), "resume");
          await resume.click();
          await bar("areas").waitFor();
        });
        await check(`${width} WP03 skip is not completion; pause returns to the overview`, async () => {
          await barButton("ข้ามไว้ก่อน").click();
          await bar("services").waitFor();
          await barButton("พักการตั้งค่า").click();
          await wizard.locator(".setup-count").waitFor();
          ok((await text(page, ".setup-count")).trim() === "1/6", "skip did not count");
          const areas = wizard.locator("li[data-step=areas]");
          ok(await areas.getAttribute("data-setup-status") === "pending", "areas still pending");
          ok((await areas.evaluate((n) => n.textContent)).includes("ข้ามไว้"), "marked skipped");
          ok(await wizard.locator("li.is-next[data-step=services]").count() === 1, "next is the step after the skipped one");
        });
        await check(`${width} PX-V2 close (X) removes the guide (no leftover card), stays closed after reload, reopens from the account menu, completion unchanged`, async () => {
          // Setup and revenue load independently. Establish the KPI before closing
          // the guide, then check immediately that the same dashboard survived.
          const revenue = page.locator("[data-kpi=net_revenue]");
          await revenue.waitFor({ state: "attached" });
          const original = await revenue.elementHandle();
          await wizard.locator("[data-guide-close]").click();
          ok(await page.locator(".setup-wizard, .setup-guide").count() === 0, "gone from the page at once");
          ok(await page.locator("[data-kpi=net_revenue]").count() === 1, "dashboard keeps working");
          ok(await original.evaluate((node) => node.isConnected && document.querySelector("[data-kpi=net_revenue]") === node), "same revenue tile retained");
          await page.reload();
          await page.locator("[data-dashboard]").waitFor();
          await page.waitForTimeout(800);
          ok(await page.locator(".setup-wizard, .setup-guide").count() === 0, "does not come back by itself");
          await page.locator(width >= 1024 ? ".profile-btn:visible" : ".account-btn:visible").first().click();
          await page.locator("dialog[open] [data-reopen-guide]").click();
          await wizard.locator(".setup-count").waitFor();
          ok((await text(page, ".setup-count")).trim() === "1/6", "completion read from the backend, unchanged");
        });
        await check(`${width} PX-V2 close on a guided step: the strip and its buttons disappear, the page and its draft stay`, async () => {
          await wizard.locator(".setup-go").click();
          await page.locator(".setup-bar").waitFor();
          await page.waitForTimeout(600);
          const view = await page.locator("#main").getAttribute("data-view");
          const content = await page.locator("#main h1").first().innerText();
          await page.locator(".setup-bar [data-guide-close]").click();
          ok(await page.locator(".setup-bar, .setup-foot").count() === 0, "strip and footer removed");
          ok(await page.locator("#main").getAttribute("data-view") === view && (await page.locator("#main h1").first().innerText()) === content, "no page change, content intact");
          ok(await page.getByRole("dialog").count() === 0, "no question asked");
          await go(page, "ภาพรวม");
          await page.locator("[data-dashboard]").waitFor();
          await page.waitForTimeout(800);
          ok(await page.locator(".setup-wizard").count() === 0, "closed everywhere");
          await page.locator(width >= 1024 ? ".profile-btn:visible" : ".account-btn:visible").first().click();
          await page.locator("dialog[open] [data-reopen-guide]").click();
          await wizard.locator(".setup-count").waitFor();
        });
        await check(`${width} WP03 the guide never opens the public storefront or a booking by itself`, async () => {
          ok(ctx.pages().length === 1, "no new tab");
          ok(!page.url().includes("/s/"), "not on the public storefront");
        });
        await check(`${width} WP03 no script errors`, async () => ok(errors.length === 0, errors.join(" | ")));
        await ctx.close();
      }
      {
        const { ctx, page } = await open(f.ops);
        await check(`${width} WP03 a fully set-up operating business does not get the guide`, async () => {
          await page.locator("[data-dashboard=operating]").waitFor();
          await page.waitForTimeout(800);
          ok(await page.locator(".setup-wizard").count() === 0, "no guide when 6/6");
        });
        await ctx.close();
      }

      // ---------------- WP04 business settings experience ----------------
      {
        const { ctx, page, errors, shot } = await open(f.partial);
        await go(page, "ตั้งค่ากิจการ");
        const settingsTab = (name) => page.locator(".settings-page").getByRole("tab", { name, exact: true });
        await check(`${width} PX-V2 settings top: no second progress card (setup progress lives in the dashboard guide)`, async () => {
          await page.locator(".settings-page .tabbar").waitFor();
          await page.waitForTimeout(600);
          ok(await page.locator(".settings-progress, .settings-page .setup-progress").count() === 0, "one progress display in the product");
        });
        await check(`${width} WP04 basic sections first, advanced (branches, history, data) apart`, async () => {
          const groups = await page.locator(".settings-page .tabbar [role=tab]").evaluateAll((ts) => ts.map((t) => `${t.textContent}:${t.dataset.group}`));
          ok(groups.join("|") === "ข้อมูลกิจการ:พื้นฐาน|ข้อมูลเอกสาร:พื้นฐาน|พื้นที่ให้บริการ:พื้นฐาน|การรับจองและจัดคิว:พื้นฐาน|สาขา:ขั้นสูง|ประวัติการเปลี่ยนแปลง:ขั้นสูง|จัดการข้อมูล:ขั้นสูง", groups.join("|"));
          ok(await page.locator(".settings-page .tab-group", { hasText: "ขั้นสูง" }).count() === 1, "advanced label");
        });
        await shot("wp04-settings");
        await check(`${width} WP04 "next" is not "saved": unsaved edit warns first, and the edit is still there after moving between tabs`, async () => {
          await page.waitForFunction(() => !document.querySelector(".settings-page select[name=province_code]")?.disabled);
          await page.locator(".settings-page [name=email]").fill("draft@example.test");
          const next = page.locator(".settings-pager").getByRole("button", { name: "ไปส่วนถัดไป: ข้อมูลเอกสาร ›" });
          await next.click();
          await page.locator(".pager-note", { hasText: "ยังไม่บันทึก" }).waitFor();
          ok(await settingsTab("ข้อมูลกิจการ").getAttribute("aria-selected") === "true", "stayed on profile");
          await next.click();
          await page.waitForFunction(() => document.querySelector(".settings-page [role=tab][aria-selected=true]")?.textContent === "ข้อมูลเอกสาร");
          await settingsTab("ข้อมูลกิจการ").click();
          ok(await page.locator(".settings-page [name=email]").inputValue() === "draft@example.test", "edit kept");
          const saved = (await h.request("GET", "/api/business-profile", undefined, f.partial)).data;
          ok(saved.email !== "draft@example.test", "moving did not save");
        });
        await check(`${width} WP04 save button reachable without scrolling to the end; help popover fits the screen`, async () => {
          await page.locator(".settings-page [name=name]").scrollIntoViewIfNeeded();
          const save = page.locator(".settings-page").getByRole("button", { name: "บันทึกข้อมูลกิจการ" });
          const box = await save.boundingBox(), vh = page.viewportSize().height;
          if (width < 720) ok(box && box.y >= 0 && box.y + box.height <= vh, `save visible on phone (${box && Math.round(box.y)})`);
          const helpBtn = page.locator(".settings-page .help-btn").first();
          await helpBtn.click();
          const pop = page.locator(".help-pop").first();
          await pop.waitFor();
          const pb = await pop.boundingBox();
          ok(pb.x >= 0 && pb.x + pb.width <= page.viewportSize().width + 1, "popover inside the screen");
          const hit = await helpBtn.evaluate((b) => { const r = b.getBoundingClientRect(), s = getComputedStyle(b, "::after"); return r.width - parseFloat(s.left || 0) - parseFloat(s.right || 0); });
          ok(hit >= 44, `help touch target ${hit}px`);
          await page.keyboard.press("Escape");
        });
        await check(`${width} WP04 no script errors`, async () => ok(errors.length === 0, errors.join(" | ")));
        await ctx.close();
      }

      // ---------------- PX-V2 WP07–WP09 one business identity for documents ----------------
      {
        const { ctx, page, errors, shot } = await open(f.ops);
        await go(page, "ตั้งค่ากิจการ");
        await page.locator(".settings-page").getByRole("tab", { name: "ข้อมูลเอกสาร", exact: true }).click();
        const issuer = page.locator("[data-doc-issuer] form");
        await check(`${width} PX-V2 document identity: issuer fields once, address and contact shown from the business details (no second copy)`, async () => {
          await issuer.waitFor();
          ok(await issuer.locator("[name=legal_name], [name=tax_id], [name=branch_code]").count() === 3, "issuer fields here");
          ok(await issuer.locator("[name=address_line], [name=phone], [name=email]").count() === 0, "address and contact are not edited twice");
          ok((await text(page, ".doc-inherit")).includes("99 ถนนทดสอบ"), "printed address from the saved profile");
          ok(await page.locator(".settings-page .tab-panel .help-btn").count() >= 4, "explanations behind ?");
        });
        await check(`${width} PX-V2 issuer save keeps document settings; the header sample reads saved data and is marked as a sample`, async () => {
          const before = (await h.request("GET", "/api/finance-settings", undefined, f.ops)).data;
          await issuer.locator("[name=legal_name]").fill(`บริษัท ร้านแอร์ทดสอบ ${width} จำกัด`);
          await issuer.getByRole("button", { name: "บันทึกข้อมูลผู้ออกเอกสาร" }).click();
          await page.locator("[data-doc-preview]").filter({ hasText: `บริษัท ร้านแอร์ทดสอบ ${width} จำกัด` }).waitFor();
          const after = (await h.request("GET", "/api/finance-settings", undefined, f.ops)).data;
          for (const k of ["vat_registered", "prices_include_vat", "footer_note", "quote_follow_up_days", "tax_documents_approved"]) ok(JSON.stringify(after[k]) === JSON.stringify(before[k]), `${k} unchanged`);
          ok(JSON.stringify(after.prefixes) === JSON.stringify(before.prefixes), "prefixes unchanged");
          ok((await text(page, ".doc-sample-tag")).includes("ตัวอย่าง"), "marked as a sample");
          ok((await page.getByRole("link", { name: "ดูตัวอย่าง PDF" }).getAttribute("href")).startsWith("/api/document-preview"), "PDF sample from the server renderer");
        });
        const prof = async () => (await h.request("GET", "/api/business-profile", undefined, f.ops)).data;
        const consentState = () => page.locator("[data-sign-consent] [data-consent-state]").getAttribute("data-consent-state");
        await check(`${width} PX-V2 signatory: a synthetic signature upload is private and not printed until the owner confirms the exact saved set`, async () => {
          // each width starts from no signatory (the fixture is shared): cleared through the same versioned API, then the page is reopened
          let cur = await prof();
          if (cur.signatory.has_signature) cur = { finance_version: (await h.request("DELETE", "/api/business-profile/images/signature", { version: cur.finance_version }, f.ops)).data.finance_version };
          ok((await h.request("PUT", "/api/business-profile/signatory", { version: cur.finance_version, name: "", title: "" }, f.ops)).status === 200, "reset");
          await go(page, "ตั้งค่ากิจการ");
          await page.locator(".settings-page").getByRole("tab", { name: "ข้อมูลเอกสาร", exact: true }).click();
          const card = page.locator("[data-signatory-card]");
          await card.locator("[name=signatory_name]").fill("ผู้ลงนาม ทดสอบ");
          await card.locator("[name=signatory_title]").fill("เจ้าของกิจการ");
          await card.locator("[data-image=signature]").locator("..").locator("input[type=file]").setInputFiles({ name: "synthetic-signature.png", mimeType: "image/png", buffer: syntheticPng(160, 50) });
          await page.getByText("บันทึกลายเซ็นแล้ว").first().waitFor();
          await page.locator("[data-signatory-card] [data-image=signature] img").waitFor();
          const s1 = (await prof()).signatory;
          ok(s1.has_signature && s1.sign_documents === false, "uploaded, not allowed to print yet");
          ok(await card.locator("[name=signatory_name]").inputValue() === "ผู้ลงนาม ทดสอบ", "typed name kept through the upload (no reload, no prompt)");
          ok(await page.getByRole("dialog").count() === 0, "no unsaved prompt");
          ok(await consentState() === "unavailable", "no permission offered before the name is saved");
          ok(await card.locator("[name=sign_documents]").count() === 0, "permission is not a checkbox saved together with a change");
          await card.getByRole("button", { name: "บันทึกผู้ลงนาม" }).click();
          await page.getByText("บันทึกผู้ลงนามแล้ว").first().waitFor();
          await page.locator("[data-doc-preview]").filter({ hasText: "ผู้ลงนาม ทดสอบ" }).waitFor();
          const set = page.locator("[data-sign-consent] [data-consent-set]");
          await set.locator(".sig-thumb img").waitFor();
          const shown = await set.textContent();
          ok(shown.includes("ผู้ลงนาม ทดสอบ") && shown.includes("เจ้าของกิจการ"), "the owner sees the exact set (name, title, signature) the permission covers");
          ok(await consentState() === "off", "not printed until confirmed");
          await page.getByRole("button", { name: "อนุญาตพิมพ์ลายเซ็นชุดนี้" }).click();
          await page.locator("[data-sign-consent] [data-consent-state=on]").waitFor();
          const s2 = (await prof()).signatory;
          ok(s2.sign_documents === true && s2.name === "ผู้ลงนาม ทดสอบ", "allowed explicitly");
          const pub = await page.request.get(`${origin}/s/${(await h.request("GET", "/api/session", undefined, f.ops)).data.slug}`);
          ok(!(await pub.text()).includes("business-profile/images"), "no signature on the public storefront");
        });
        await check(`${width} PX-V2-CLOSURE FIX 02 changing the signatory withdraws the permission; it is confirmed again for the new set`, async () => {
          const card = page.locator("[data-signatory-card]");
          await card.locator("[name=signatory_name]").fill("ผู้ลงนาม คนใหม่");
          ok(await page.getByRole("button", { name: "อนุญาตพิมพ์ลายเซ็นชุดนี้" }).count() === 0, "nothing to confirm while allowed");
          await card.getByRole("button", { name: "บันทึกผู้ลงนาม" }).click();
          await page.getByText("ระบบหยุดพิมพ์ลายเซ็นจนกว่าจะอนุญาตชุดใหม่").first().waitFor();
          await page.locator("[data-sign-consent] [data-consent-state=off]").waitFor();
          ok((await prof()).signatory.sign_documents === false, "the previous person's signature is not printed with the new name");
          ok((await page.locator("[data-sign-consent] [data-consent-set]").textContent()).includes("ผู้ลงนาม คนใหม่"), "the new set is shown for confirmation");
          await page.getByRole("button", { name: "อนุญาตพิมพ์ลายเซ็นชุดนี้" }).click();
          await page.locator("[data-sign-consent] [data-consent-state=on]").waitFor();
        });
        await check(`${width} PX-V2-CLOSURE FIX 01 a change saved in another tab is never overwritten by this screen`, async () => {
          const now = await prof();
          // another editor (second tab) changes the signatory title
          const other = await h.request("PUT", "/api/business-profile/signatory", { version: now.finance_version, title: "กรรมการ (อีกแท็บ)" }, f.ops);
          ok(other.status === 200, "other tab saved");
          await issuer.locator("[name=legal_name]").fill("ชื่อจากหน้าจอเก่า");
          await issuer.getByRole("button", { name: "บันทึกข้อมูลผู้ออกเอกสาร" }).click();
          await page.locator("[data-doc-issuer]").getByText("โหลดใหม่").first().waitFor();
          const after = await prof();
          ok(after.legal_name === now.legal_name, "issuer name not overwritten by the stale screen");
          ok(after.signatory.title === "กรรมการ (อีกแท็บ)" && after.signatory.sign_documents === false, "the other tab's change kept (and it withdrew the permission)");
          await page.locator("[data-signatory-card] [name=signatory_title]").fill("เจ้าของกิจการ");
          await page.locator("[data-signatory-card]").getByRole("button", { name: "บันทึกผู้ลงนาม" }).click();
          await page.locator("[data-signatory-card]").getByText("หน้าจออื่น").first().waitFor();
          ok((await prof()).signatory.title === "กรรมการ (อีกแท็บ)", "signatory not overwritten by the stale screen");
          // reload, then confirm the current set so the next check issues a signed document
          page.once("dialog", (d) => d.accept().catch(() => {})); // leaving the refused (still unsaved) edits
          await page.reload();
          await go(page, "ตั้งค่ากิจการ");
          await page.locator(".settings-page").getByRole("tab", { name: "ข้อมูลเอกสาร", exact: true }).click();
          await page.getByRole("button", { name: "อนุญาตพิมพ์ลายเซ็นชุดนี้" }).click();
          await page.locator("[data-sign-consent] [data-consent-state=on]").waitFor();
          ok(await issuer.locator("[name=legal_name]").inputValue() === now.legal_name, "after reload the screen shows the saved issuer");
        });
        await check(`${width} PX-V2-CLOSURE FIX 03 print opens the issued PDF; the on-screen summary is never printed`, async () => {
          const key = () => ({ "Idempotency-Key": require("node:crypto").randomUUID() });
          const cust = (await h.request("POST", "/api/customers", { name: `ลูกค้าพิมพ์ ${width}`, phone: "000-000-0071" }, f.ops, key())).data;
          const q = await h.request("POST", "/api/quotations", { customer_id: cust.id, lines: [{ description: "ล้างแอร์ (ทดสอบ)", qty: 1, unit_satang: 80000 }] }, f.ops, key());
          ok(q.status === 201, JSON.stringify(q.data));
          ok(Boolean((await h.request("GET", `/api/documents/${q.data.id}`, undefined, f.ops)).data.seller.signature_asset_id), "issued with the confirmed signature");
          await go(page, "การเงินและเอกสาร");
          await page.getByRole("row").filter({ hasText: q.data.number }).getByRole("button", { name: "เปิด" }).click();
          const dialog = page.getByRole("dialog");
          await dialog.locator(".doc-sheet").waitFor();
          ok(await dialog.getByRole("button", { name: "พิมพ์", exact: true }).count() === 0, "no browser print of the HTML summary");
          const link = dialog.getByRole("link", { name: "พิมพ์ (PDF)" });
          ok(await link.getAttribute("href") === `/api/documents/${q.data.id}/pdf?view=print` && await link.getAttribute("target") === "_blank", "print opens the issued PDF");
          const pdf = await page.request.get(origin + (await link.getAttribute("href")));
          ok(pdf.status() === 200 && pdf.headers()["content-type"] === "application/pdf" && pdf.headers()["content-disposition"].startsWith("inline"), "same server PDF, shown inline for printing");
          ok((await pdf.body()).subarray(0, 5).toString() === "%PDF-", "a PDF");
          ok((await dialog.locator("[data-doc-signatory]").getAttribute("data-doc-signatory")) === "signed" && (await text(page, "[data-doc-signatory]")).includes("ไฟล์ PDF"), "screen says the signature image is in the issued PDF");
          await page.emulateMedia({ media: "print" });
          ok(!(await dialog.locator(".doc-sheet").isVisible()), "the HTML summary is hidden when printing");
          ok(await dialog.locator(".doc-print-note").isVisible(), "printing the screen points to the PDF instead");
          await page.emulateMedia({ media: "screen" });
          ok(!(await dialog.locator(".doc-print-note").isVisible()), "note only in print");
          await page.keyboard.press("Escape");
          await go(page, "ตั้งค่ากิจการ");
          await page.locator(".settings-page").getByRole("tab", { name: "ข้อมูลเอกสาร", exact: true }).click();
          await page.locator("[data-signatory-card]").waitFor();
        });
        await shot("v2-document-identity");
        await check(`${width} PX-V2 finance page: issuer shown read-only with a way back; only document and tax settings are edited there`, async () => {
          await go(page, "การเงินและเอกสาร");
          await page.getByRole("tab", { name: "ตั้งค่าเอกสาร" }).click();
          await page.locator("[data-issuer-summary]").waitFor();
          ok(await page.locator("#main [name=legal_name], #main [name=tax_id], #main [name=address]").count() === 0, "no duplicate issuer form");
          ok((await text(page, "[data-issuer-summary]")).includes(`บริษัท ร้านแอร์ทดสอบ ${width} จำกัด`), "shows the saved issuer");
          await page.getByRole("button", { name: "แก้ไขข้อมูลกิจการ" }).click();
          await page.locator("[data-doc-issuer]").waitFor();
        });
        await check(`${width} PX-V2 no script errors (document identity)`, async () => ok(errors.length === 0, errors.join(" | ")));
        await ctx.close();
      }

      // ---------------- WP05 simplified scheduling ----------------
      {
        const { ctx, page, errors, shot } = await open(f.ops);
        await go(page, "เวลาทำงานและการรับจอง");
        const heading = (name) => page.locator("#main h2, #main h3").filter({ hasText: name });
        await check(`${width} PX-V2 one entry with short sections (week, queue, technicians, special days); advanced hidden until asked`, async () => {
          await page.getByRole("heading", { name: "เวลาทำงานและการรับจอง", level: 1 }).waitFor();
          for (const name of ["เวลาทำการประจำสัปดาห์", "การจัดคิว", "เวลาของช่าง", "วันหยุดพิเศษและงานนอกเวลา"]) ok(await heading(name).count() >= 1, name);
          ok(!/(^|s)[A-E]. /.test(await text(page, "#main")), "no A–E letters");
          ok((await page.locator("#main").evaluate((n) => n.textContent)).includes("เวลาเดินทางหลังงาน"), "travel buffer field");
          ok(!(await page.locator("details.hours-advanced").evaluate((d) => d.open)), "advanced closed");
          ok(!(await page.getByLabel("ตารางของ").isVisible()), "scope selector is advanced");
          ok(!(await page.getByLabel("ต้องอนุมัติ OT รายช่างและวันที่").isVisible()), "OT approval is advanced");
        });
        await check(`${width} WP05 hours vs start interval explained with an example from saved values (technician hours here)`, async () => {
          const ex = page.locator("[data-schedule-example]");
          const exText = await ex.evaluate((n) => n.textContent);
          ok(exText.includes("ช่วงเวลาเริ่มงาน"), "explains (folded until asked)");
          ok(await ex.locator("[data-example-source=technician]").count() === 1, "from technician hours");
          ok(exText.includes("08:00–18:00") && exText.includes("ล้างแอร์ติดผนัง ใช้ 60 นาที"), exText);
          ok((await page.locator("[data-ot-meaning]").evaluate((n) => n.textContent)).includes("ไม่ใช่ค่าแรง"), "OT is not wages (behind ?)");
        });
        await check(`${width} WP05 technicians listed from their profiles; save still needs a queue check`, async () => {
          ok((await text(page, ".hours-week")).length > 0, "week summary");
          ok((await page.locator("#main").evaluate((n) => n.textContent)).includes("ช่างพันธมิตรวิชัย"), "partner listed (folded on the page)");
          ok(await page.getByRole("button", { name: "บันทึกนโยบายที่ตรวจแล้ว" }).isDisabled(), "no save before preview");
        });
        await check(`${width} WP05 travel buffer saves through the same settings API`, async () => {
          const before = (await h.request("GET", "/api/settings", undefined, f.ops)).data;
          const want = before.buffer_min === 45 ? 30 : 45;
          await page.locator("#main [name=buffer_min]").fill(String(want));
          await page.getByRole("button", { name: "บันทึกการจัดคิว" }).click();
          await page.locator(".save-ok", { hasText: "บันทึกการจัดคิวแล้ว" }).waitFor();
          ok((await h.request("GET", "/api/settings", undefined, f.ops)).data.buffer_min === want, "persisted");
        });
        await check(`${width} FIX 04 check/save stay reachable with the unsaved state; the settings tab only summarises`, async () => {
          const bar = page.locator(".hours-actions");
          ok(await page.locator("[data-hours-state=clean]").count() === 1, "clean at start");
          await page.getByLabel("วันหรือข้อยกเว้น").selectOption("w1");
          await page.getByLabel("รูปแบบเวลา").selectOption("ranges");
          await page.locator("[data-hours-state=unsaved]").waitFor();
          const b = await bar.boundingBox(), vh = page.viewportSize().height;
          ok(b && b.y + b.height <= vh + 1 && b.y >= 0, "action bar on screen while editing");
          ok(await bar.getByRole("button", { name: "บันทึกนโยบายที่ตรวจแล้ว" }).isDisabled(), "save needs a check first");
          await bar.getByRole("button", { name: "ตรวจคิวและงานที่ได้รับผลกระทบ" }).click();
          await page.locator("[data-hours-state=checked]").waitFor();
          ok(!(await page.locator("details.hours-intro").evaluate((d) => d.open)), "explanation opens on request");
          await shot("fix04-scheduling");
          await page.getByLabel("รูปแบบเวลา").selectOption("inherit");
          await go(page, "ตั้งค่ากิจการ");
          // the day was edited and not saved: leaving asks first (Fix B); this check leaves on purpose
          await page.locator("dialog[open][data-unsaved-dialog]").getByRole("button", { name: "ออกจากหน้าโดยไม่บันทึก" }).click();
          await page.locator(".settings-page").getByRole("tab", { name: "การรับจองและจัดคิว", exact: true }).click();
          await page.locator("[data-queue-summary]").waitFor();
          ok(await page.locator(".settings-page [name=buffer_min], .settings-page [name=step_min]").count() === 0, "no second editing form");
          await page.getByRole("button", { name: "แก้ไขเวลาทำงาน" }).click();
          await page.getByRole("heading", { name: "เวลาทำงานและการรับจอง", level: 1 }).waitFor();
        });
        await shot("wp05-basic");
        await check(`${width} WP05 advanced opens with per-scope schedules, teams, OT policy and approval`, async () => {
          await page.locator("details.hours-advanced > summary").click();
          await page.getByLabel("ตารางของ").waitFor();
          ok(await page.getByLabel("ต้องอนุมัติ OT รายช่างและวันที่").isVisible(), "OT approval visible");
        });
        await shot("wp05-advanced");
        await check(`${width} WP05 no script errors`, async () => ok(errors.length === 0, errors.join(" | ")));
        await ctx.close();
      }
      // ---------------- WP06 smart service areas ----------------
      const shopAt = async (key, district, sub) => {
        await admin.query("DELETE FROM auth_limits");
        const r = await h.request("POST", "/api/register", { email: `px-area-${key}-${width}-${f.tag}@example.test`, password: f.password, name: "เจ้าของร้าน", tenant_name: `ร้านพื้นที่ ${key} ${width}` }, undefined, { "Idempotency-Key": require("node:crypto").randomUUID() });
        const s = { cookie: r.cookie, csrf: r.data.csrf_token };
        const p = (await h.request("GET", "/api/business-profile", undefined, s)).data;
        const put = await h.request("PUT", "/api/business-profile", { version: p.version, name: p.name, timezone: "Asia/Bangkok", legal_name: "", branch_code: "00000", tax_id: "", address_line: "1 ถนนทดสอบ", province_code: district.slice(0, 2), district_code: district, subdistrict_code: sub, phone: "000-000-4004", email: "", public: { phone: false, email: false, address: false } }, s, { "Idempotency-Key": require("node:crypto").randomUUID() });
        if (put.status !== 200) throw new Error("profile " + JSON.stringify(put.data));
        return s;
      };
      {
        const owner = await shopAt("kt", "1033", "103301");
        const activeCodes = async () => (await h.request("GET", "/api/service-areas", undefined, owner)).data.filter((r) => r.active).map((r) => r.area_code).sort();
        const { ctx, page, errors, shot } = await open(owner);
        await go(page, "ตั้งค่ากิจการ");
        await page.locator(".settings-page").getByRole("tab", { name: "พื้นที่ให้บริการ", exact: true }).click();
        const own = page.locator("[data-plan-group=bkk-inner]");
        await check(`${width} WP06 คลองเตย: base shown, its own operating group first, ดอนเมือง not suggested, no invented distances`, async () => {
          await page.locator("[data-base='1033']").waitFor();
          ok((await text(page, "[data-base]")).includes("เขตคลองเตย"), "base");
          ok(!(await own.evaluate((d) => d.open)), "groups start collapsed (FIX 05)");
          ok((await own.locator("summary").innerText()).includes("15 พื้นที่ · เปิดอยู่ 0"), await own.locator("summary").innerText());
          ok(await page.locator(".area-suggest-title").count() === 1 && await page.locator(".settings-page .tab-panel").evaluate((n) => { const a = n.querySelector(".area-active, .empty"), t = n.querySelector(".area-suggest-title"); return a && t && (a.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING); }), "active areas before the suggestions");
          await own.locator("summary").click();
          ok((await own.innerText()).includes("ไม่ใช่เขตการปกครอง"), "labelled as an operating group, not a boundary");
          ok(await own.locator("[data-pick='1036']").count() === 0, "ดอนเมือง not in the คลองเตย group");
          ok(await page.locator("[data-plan-group=nearby]").count() === 0, "no distance list where the master has no coordinates");
          ok((await page.locator(".area-effects .help-btn").getAttribute("aria-label")) === "พื้นที่ให้บริการมีผลกับอะไร", "effects behind ?");
          const effects = await page.locator("[data-area-effects]").evaluate((n) => n.textContent);
          ok(effects.includes("ระบบไม่ปฏิเสธการจองตามพื้นที่") && effects.includes("จำกัดงานด่วนตามพื้นที่ให้บริการ") && effects.includes("สาขาที่กำหนดพื้นที่ดูแล"), "scheduled / urgent / branch effects as enforced");
        });
        await shot("wp06-groups");
        await check(`${width} WP06 multi-select: unselect before confirming; only the chosen areas are added`, async () => {
          await own.locator("[data-pick='1007'] input").uncheck();
          await own.locator("[data-pick='1004'] input").uncheck();
          await own.getByRole("button", { name: "เพิ่มพื้นที่ที่เลือก" }).click();
          await page.locator(".area-active [data-area='1033']").waitFor();
          const codes = await activeCodes();
          ok(codes.length === 13 && !codes.includes("1007") && !codes.includes("1004") && codes.includes("1033"), codes.join(","));
        });
        await check(`${width} WP06 a concurrent change cannot be overwritten by a stale remove`, async () => {
          const change = active => h.request("PUT", "/api/service-areas", {
            mode: "merge", areas: [{ area_code: "1039", active }],
          }, owner);
          const item = page.locator(".area-active [data-area='1039']");
          await item.waitFor();
          ok((await change(false)).status === 200 && (await change(true)).status === 200, "simulated second tab changed the area");
          const [response] = await Promise.all([
            page.waitForResponse(r => r.request().method() === "PUT" && r.url().endsWith("/api/service-areas")),
            item.getByRole("button", { name: "นำออก", exact: true }).click(),
          ]);
          ok(response.status() === 409 && (await response.json()).error === "AREA_REVIEW_CHANGED", "stale removal rejected");
          await page.getByText(/พื้นที่ให้บริการเปลี่ยนหลังตรวจรายการ/).waitFor();
          await item.waitFor();
          ok((await activeCodes()).includes("1039"), "the newer area state is preserved");
        });
        await check(`${width} WP06 remove = switch off: hidden from the active list, listed under removed, restorable`, async () => {
          await page.locator(".area-active [data-area='1039']").getByRole("button", { name: "นำออก" }).click();
          await openRemoved(page);
          await page.locator(".area-removed [data-area='1039'].is-off").waitFor();
          ok((await text(page, "details.area-removed > summary")).includes("(1)"), "removed count shown");
          ok(await page.locator(".area-active [data-area='1039']").count() === 0, "not in active list");
          const removedText = await text(page, "[data-removed-effect]");
          ok(removedText.includes("ไม่ได้ปฏิเสธงานนัดหมาย") && !removedText.includes("ไม่รับงานใหม่"), "removed wording matches the backend");
          ok(!(await activeCodes()).includes("1039"), "inactive on the server");
          const row = (await h.request("GET", "/api/service-areas", undefined, owner)).data.find((r) => r.area_code === "1039");
          ok(row && row.active === false, "kept, not deleted");
          await shot("wp06-removed");
          await page.locator(".area-removed [data-area='1039']").getByRole("button", { name: "เปิดใช้อีกครั้ง" }).click();
          await page.locator(".area-active [data-area='1039']").waitFor();
          ok((await activeCodes()).includes("1039"), "restored");
        });
        await check(`${width} WP06 re-adding a removed area from a group needs an explicit confirmation`, async () => {
          await page.locator(".area-active [data-area='1039']").getByRole("button", { name: "นำออก" }).click();
          await page.locator(".area-removed [data-area='1039']").waitFor({ state: "attached" });
          if (!(await own.evaluate((d) => d.open))) await own.locator("summary").click();
          const pick = own.locator("[data-pick='1039']");
          ok((await pick.innerText()).includes("เคยนำออก"), "marked");
          await pick.locator("input").check();
          for (const c of ["1007", "1004"]) await own.locator(`[data-pick='${c}'] input`).uncheck();
          await own.getByRole("button", { name: "เพิ่มพื้นที่ที่เลือก" }).click();
          await own.locator(".pick-reopen:not([hidden])").waitFor();
          if (!(await own.evaluate((d) => d.open))) await own.locator("summary").click();
          ok(!(await activeCodes()).includes("1039"), "not reopened before confirming");
          await own.locator(".pick-reopen input").check();
          await own.getByRole("button", { name: "เพิ่มพื้นที่ที่เลือก" }).click();
          await page.locator(".area-active [data-area='1039']").waitFor();
          ok((await activeCodes()).includes("1039"), "reopened after confirming");
        });
        await check(`${width} FIX 05 adding a group keeps concurrent-update protection: a change made elsewhere stops the whole save`, async () => {
          await page.reload();
          await go(page, "ตั้งค่ากิจการ");
          await page.locator(".settings-page").getByRole("tab", { name: "พื้นที่ให้บริการ", exact: true }).click();
          const g = page.locator("[data-plan-group=bkk-inner]");
          await g.locator("summary").click();
          await g.locator("[data-pick='1004'] input").check();
          await g.locator("[data-pick='1007'] input").check();
          await h.request("PUT", "/api/service-areas", { mode: "merge", areas: [{ area_code: "1004", active: false, expected_version: null }] }, owner, { "Idempotency-Key": require("node:crypto").randomUUID() });
          await g.getByRole("button", { name: "เพิ่มพื้นที่ที่เลือก" }).click();
          await page.getByText("พื้นที่บางส่วนเพิ่งถูกเปลี่ยนจากหน้าจออื่น").waitFor();
          const codes = await activeCodes();
          ok(!codes.includes("1007") && !codes.includes("1004"), "nothing from the stale selection was saved: " + codes.join(","));
        });
        await check(`${width} GPS policy: a Bangkok shop (คลองเตย / พระโขนง / ประเวศ positions) is never offered districts of the next province`, async () => {
          const box = page.locator(".area-add");
          for (const [lat, lng] of [[13.708, 100.583], [13.702, 100.601], [13.717, 100.694]]) {
            await page.evaluate(([la, lo]) => { window.__gpsCalls = 0; navigator.geolocation.getCurrentPosition = (ok) => { window.__gpsCalls++; ok({ coords: { latitude: la, longitude: lo, accuracy: 20 } }); }; }, [lat, lng]);
            await box.getByRole("button", { name: "ใช้ตำแหน่งปัจจุบัน" }).click();
            await box.locator("[data-locate=no-coordinates]").waitFor();
            ok(await page.evaluate(() => window.__gpsCalls) === 0, "no permission asked when the province has no coordinates");
            ok(await box.locator(".locate-picks .btn").count() === 0, "no district offered");
          }
          ok((await text(page, "[data-locate]")).includes("กรุงเทพมหานคร ยังไม่มีข้อมูลพิกัดเขต"), "says why");
        });
        await check(`${width} GPS policy: with a province chosen by the person (สมุทรปราการ) only its districts are ordered; a point far from any is not guessed`, async () => {
          const box = page.locator(".area-add");
          await box.locator("select[name=province_code]").selectOption("11");
          await page.evaluate(() => { navigator.geolocation.getCurrentPosition = (ok) => ok({ coords: { latitude: 13.599, longitude: 100.597, accuracy: 20 } }); });
          await box.getByRole("button", { name: "ใช้ตำแหน่งปัจจุบัน" }).click();
          await box.locator("[data-locate=picks]").waitFor();
          ok((await text(page, "[data-locate]")).includes("ไม่ได้ยืนยันว่าร้านอยู่ในเขตนั้น"), "approximate, not proof of location");
          await box.locator(".locate-picks .btn").first().click();
          ok((await box.locator("select[name=district_code]").inputValue()).startsWith("11"), "a Samut Prakan district");
          await page.evaluate(() => { navigator.geolocation.getCurrentPosition = (ok) => ok({ coords: { latitude: 13.2, longitude: 100.6, accuracy: 20 } }); });
          await box.getByRole("button", { name: "ใช้ตำแหน่งปัจจุบัน" }).click();
          await box.locator("[data-locate=none-near]").waitFor();
          ok(await box.locator(".locate-picks .btn").count() === 0, "nothing guessed far from every district");
        });
        await shot("fix05-areas");
        await check(`${width} WP06 no script errors`, async () => ok(errors.length === 0, errors.join(" | ")));
        await ctx.close();
      }
      {
        const owner = await shopAt("cm", "5001", "500101");
        const { ctx, page, shot } = await open(owner);
        await go(page, "ตั้งค่ากิจการ");
        await page.locator(".settings-page").getByRole("tab", { name: "พื้นที่ให้บริการ", exact: true }).click();
        await check(`${width} WP06 a province outside the presets (เชียงใหม่): approximate nearby districts, none preselected, no group`, async () => {
          const near = page.locator("[data-plan-group=nearby]");
          await near.waitFor();
          ok((await near.locator("summary").innerText()).includes("พื้นที่"), "name and count first");
          await near.locator("summary").click();
          ok((await near.innerText()).includes("โดยประมาณ") && (await near.innerText()).includes("กม."), "approximate with km");
          ok(await near.locator("input:checked").count() === 0, "nothing preselected");
          ok((await near.innerText()).includes("สันทราย"), "neighbour listed");
          ok(await page.locator("[data-plan-group]:not([data-plan-group=nearby])[open]").count() === 0, "no own group");
          ok((await h.request("GET", "/api/service-areas", undefined, owner)).data.length === 0, "nothing added automatically");
        });
        await check(`${width} Founder: add box first with on-device location help; a pick fills the picker, nothing is added until confirmed`, async () => {
          const box = page.locator(".area-add");
          ok(await page.locator(".settings-page .tab-panel").evaluate((n) => { const a = n.querySelector(".area-add"), l = n.querySelector(".area-active, .empty"); return !!(a && l && (a.compareDocumentPosition(l) & Node.DOCUMENT_POSITION_FOLLOWING)); }), "add box above the area list");
          await page.evaluate(() => { navigator.geolocation.getCurrentPosition = (ok) => ok({ coords: { latitude: 18.79, longitude: 98.985, accuracy: 30 } }); });
          await box.getByRole("button", { name: "ใช้ตำแหน่งปัจจุบัน" }).click();
          const picks = box.locator(".locate-picks .btn");
          await picks.first().waitFor();
          ok((await picks.count()) <= 3 && (await picks.first().innerText()).includes("กม."), "up to three approximate picks");
          ok((await box.innerText()).includes("พิกัดไม่ถูกบันทึก"), "position not saved");
          await picks.first().click();
          ok(await box.locator("select[name=province_code]").inputValue() === "50" && (await box.locator("select[name=district_code]").inputValue()).startsWith("50"), "picker filled");
          ok((await h.request("GET", "/api/service-areas", undefined, owner)).data.length === 0, "nothing added by the location");
          await box.getByRole("button", { name: "เพิ่มพื้นที่", exact: true }).click();
          await page.locator(".area-active [data-area]").first().waitFor();
          ok((await h.request("GET", "/api/service-areas", undefined, owner)).data.filter((r) => r.active).length === 1, "added after confirming");
          await page.evaluate(() => { navigator.geolocation.getCurrentPosition = (ok, fail) => fail({ code: 1 }); });
          await box.getByRole("button", { name: "ใช้ตำแหน่งปัจจุบัน" }).click();
          await box.getByText("ไม่ได้รับอนุญาตให้ใช้ตำแหน่ง").waitFor();
          ok(await box.locator("select[name=province_code]").isEnabled(), "manual choice still works");
        });
        await shot("founder-area-add");
        await shot("wp06-other-province");
        await ctx.close();
      }
      {
        const { ctx, page } = await open(f.fresh);
        await check(`${width} GPS policy: without a chosen or saved province the position is not used`, async () => {
          await go(page, "ตั้งค่ากิจการ");
          await page.locator(".settings-page").getByRole("tab", { name: "พื้นที่ให้บริการ", exact: true }).click();
          const box = page.locator(".area-add");
          await page.evaluate(() => { window.__gpsCalls = 0; navigator.geolocation.getCurrentPosition = () => { window.__gpsCalls++; }; });
          await box.getByRole("button", { name: "ใช้ตำแหน่งปัจจุบัน" }).click();
          await box.locator("[data-locate=need-province]").waitFor();
          ok(await page.evaluate(() => window.__gpsCalls) === 0, "no permission asked");
        });
        await ctx.close();
      }
      {
        const { ctx, page } = await open(f.fresh);
        await check(`${width} WP05 nothing saved yet: no invented example hours`, async () => {
          await go(page, "เวลาทำงานและการรับจอง");
          await page.locator("[data-schedule-example=none]").waitFor({ state: "attached" });
          ok(!(await page.locator("[data-schedule-example]").evaluate((n) => n.textContent)).includes("08:00–17:00"), "no default hours shown");
        });
        await ctx.close();
      }
    }
    // WP02 subscription inactive is told apart from "not in plan": a suspended Free business reads, sees a banner, and the owner can open plans.
    {
      const r = await h.register("px-suspended");
      await admin.query("UPDATE subscriptions SET status='SUSPENDED' WHERE tenant_id=$1", [r.tenant_id]);
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "th-TH" });
      await ctx.addCookies([{ name: "ff_session", value: r.cookie.split("=")[1], url: origin }]);
      const page = await ctx.newPage();
      await page.goto(origin + "/?login");
      await check("1440 WP02 suspended subscription: banner states it (not a plan lock), owner can open plans", async () => {
        const banner = page.locator(".plan-banner[data-plan-state=SUSPENDED]");
        await banner.waitFor({ timeout: 15000 });
        ok((await banner.innerText()).includes("ถูกระงับ"), "says suspended");
        ok(await banner.getByRole("button", { name: "ดูแพ็กเกจ" }).count() === 1, "owner can act");
      });
      await page.screenshot({ path: path.join(out, "wp02-suspended-1440.png") });
      await ctx.close();
    }
  } finally {
    await browser.close();
    await h.close();
    await admin.end();
  }
  const failed = results.filter((r) => !r[1]);
  for (const [name, pass, why] of results) console.log(`${pass ? "PASS" : "FAIL"} ${name}${why ? " :: " + why : ""}`);
  console.log(`SUMMARY ${results.length - failed.length}/${results.length} PASS (screenshots: ${out})`);
  if (failed.length) process.exitCode = 1;
}).catch((e) => { console.error(e); process.exit(1); });
