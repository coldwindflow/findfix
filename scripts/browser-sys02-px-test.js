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
        await page.goto(origin);
        await page.getByRole("navigation", { name: "เมนูหลัก" }).first().waitFor();
        return { ctx, page, errors, shot: (name) => page.screenshot({ path: path.join(out, `${name}-${width}.png`), fullPage: true }) };
      };
      const text = async (page, sel) => (await page.locator(sel).first().innerText()).replace(/\s+/g, " ");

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
          ok(await page.locator(".cc-chart").count() === 1, "chart");
          ok(await page.locator(".cc-donut").count() === 1, "donut");
          await page.locator(".cc-table summary").click();
          ok((await text(page, ".cc-table")).includes("2,350.00"), "table view lists the day");
        });
        await shot("wp01-operating-owner");
        await check(`${width} WP01 period selector: last month has no activity and says so (no unexplained zeros)`, async () => {
          await page.locator("[data-period=last_month]").click();
          await page.locator("[data-money-empty]").waitFor();
          ok(await page.locator("[data-kpi=net_revenue]").count() === 0, "no zero tiles");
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
          await lock.getByText("มีในแพ็กเกจ FindFix Business ขึ้นไป").waitFor();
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
        await check(`${width} WP01 new business: guided setup leads, no wall of zeros or empty boards`, async () => {
          await page.locator("[data-dashboard=new]").waitFor();
          ok(await page.locator(".setup-guide").count() === 1, "setup guide");
          ok(await page.locator(".kpi-row, .cc, .board").count() === 0, "no zero KPIs, money or day-board");
          ok(await page.locator(".empty").count() === 0, "no stacked empty states");
        });
        await shot("wp01-new");
        await ctx.close();
      }

      // ---------------- WP02 plan-aware navigation ----------------
      const navReady = (page) => page.locator("nav.nav[data-plan-access=ok]").first().waitFor({ timeout: 15000 });
      const described = (loc) => loc.evaluate((b) => (b.getAttribute("aria-describedby") || "").split(" ").map((id) => document.getElementById(id)?.textContent || "").join(" "));
      {
        const { ctx, page, shot } = await open(f.freebiz);
        await navReady(page);
        if (width >= 1024) {
          await check(`${width} WP02 Free owner: paid pages are locked before a click, with the plan name from the catalogue`, async () => {
            const nav = page.locator(".sidebar nav.nav");
            const inv = nav.locator("[data-nav=inventory]");
            ok(await inv.getAttribute("data-locked") === "inventory", "inventory locked");
            ok((await inv.locator(".nav-lock").innerText()).includes("Business"), "inventory needs Business");
            ok((await nav.locator("[data-nav=branches] .nav-lock").innerText()).includes("Team"), "branches needs Team");
            ok((await nav.locator("[data-nav=b2b] .nav-lock").innerText()).includes("ไม่มีในแพ็กเกจ"), "b2b is not in a self-service plan");
            ok(await nav.getByRole("button", { name: "คลังและจัดซื้อ", exact: true }).count() === 1, "accessible name stays the page name");
            ok((await described(inv)).includes("ต้องใช้แพ็กเกจ Business"), "lock is the description");
            const upgrade = nav.locator(".nav-group", { has: page.locator(".nav-caption", { hasText: "เครื่องมือเพิ่มเติมและการอัปเกรด" }) });
            ok(await upgrade.locator("[data-nav=inventory], [data-nav=analytics], [data-nav=growth]").count() === 3, "locked pages are grouped under F");
            for (const k of ["storefront", "claims", "network", "finance", "service"]) ok(await nav.locator(`[data-nav=${k}]`).getAttribute("data-locked") === null, `${k} is in Free`);
            for (const [cap, keys] of [["งานประจำวัน", ["dashboard"]], ["ลูกค้าและการขาย", ["catalog", "storefront"]], ["การเงิน", ["finance"]], ["ตั้งค่า", ["settings", "hours"]]])
              for (const k of keys) ok(await nav.locator(".nav-group", { has: page.locator(".nav-caption", { hasText: cap }) }).locator(`[data-nav=${k}]`).count() === 1, `${k} in ${cap}`);
          });
          await page.locator(".sidebar").screenshot({ path: path.join(out, `wp02-menu-free-top-${width}.png`) });
          await page.locator(".sidebar nav.nav").evaluate((n) => { n.scrollTop = n.scrollHeight; n.closest(".sidebar").scrollTop = 1e6; });
          await page.locator(".sidebar").screenshot({ path: path.join(out, `wp02-menu-free-upgrade-${width}.png`) });
        } else {
          await check(`${width} WP02 Free owner (phone): locked pages sit behind one collapsed row with the plan name`, async () => {
            await page.getByRole("navigation", { name: "เมนูหลัก" }).getByRole("button", { name: "เพิ่มเติม", exact: true }).click();
            const sheet = page.getByRole("dialog");
            const locked = sheet.locator("details.more-locked");
            ok(await locked.count() === 1, "one collapsed upgrade row");
            ok(!(await locked.evaluate((d) => d.open)), "collapsed by default");
            ok(await sheet.locator("[data-more=inventory]").isVisible() === false, "locked items hidden until opened");
            await locked.locator("summary").click();
            ok((await sheet.locator("[data-more=inventory] .lock-plan").innerText()).includes("ต้องใช้แพ็กเกจ Business"), "plan shown");
            await page.screenshot({ path: path.join(out, `wp02-menu-free-${width}.png`) });
            await sheet.locator("[data-more=inventory]").click();
          });
        }
        await check(`${width} WP02 a locked page explains the plan (enforced by the API, not only hidden)`, async () => {
          if (width >= 1024) await page.locator(".sidebar [data-nav=inventory]").click();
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
            for (const k of ["inventory", "analytics", "growth", "insights"]) ok(await nav.locator(`[data-nav=${k}]`).getAttribute("data-locked") === null, `${k} open`);
            ok((await nav.locator("[data-nav=branches] .nav-lock").innerText()).includes("Team"), "branches needs Team");
          } else {
            await nav.getByRole("button", { name: "เพิ่มเติม", exact: true }).click();
            const sheet = page.getByRole("dialog");
            ok(await sheet.locator("[data-more=inventory]:not(.locked)").count() === 1, "inventory open");
            await sheet.locator("details.more-locked summary").click();
            ok((await sheet.locator("[data-more=workforce] .lock-plan").innerText()).includes("Team"), "workforce needs Team");
          }
        });
        await ctx.close();
      }
      for (const [who, role] of [[f.ops.dispatcher, "dispatcher"], [f.ops.accountant, "accountant"]]) {
        const { ctx, page } = await open(who);
        await navReady(page);
        await check(`${width} WP02 ${role}: no upsell (locked pages are not offered to a role that cannot buy)`, async () => {
          ok(await page.locator("nav.nav [data-locked]").count() === 0, "no locked items in the menu");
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
          if (sidebar) ok(await page.locator(".sidebar [data-nav=inventory]").getAttribute("data-locked") === null, "B (Business) has inventory");
          await page.locator(sidebar ? ".profile-btn:visible" : ".account-btn:visible").first().click();
          await page.locator("dialog[open] .biz-item", { hasText: f.switcher.freeName }).click();
          await page.locator("dialog[open] .biz-step [name=password]").fill(f.switcher.password);
          await page.locator("dialog[open] .biz-step").getByRole("button", { name: "สลับไปกิจการนี้" }).click();
          await page.waitForFunction((name) => !document.querySelector("dialog[open]") && document.querySelector(".tenant-name")?.textContent === name, f.switcher.freeName); // the shell of business A, not the closing B
          await navReady(page);
          if (sidebar) ok(await page.locator(".sidebar [data-nav=inventory]").getAttribute("data-locked") === "inventory", "A (Free) locks inventory");
          else {
            await page.getByRole("navigation", { name: "เมนูหลัก" }).getByRole("button", { name: "เพิ่มเติม", exact: true }).click();
            await page.getByRole("dialog").locator("details.more-locked summary").click();
            ok(await page.getByRole("dialog").locator("[data-more=inventory][data-locked=inventory]").count() === 1, "A (Free) locks inventory");
          }
        });
        await ctx.close();
      }
      {
        const ctx = await browser.newContext({ viewport: { width, height: 900 }, locale: "th-TH" });
        await ctx.addCookies([{ name: "ff_session", value: f.freebiz.cookie.split("=")[1], url: origin }]);
        const page = await ctx.newPage();
        await page.route("**/api/entitlements", (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"INTERNAL_ERROR"}' }));
        await page.goto(origin);
        await check(`${width} WP02 entitlements unavailable: no guessed locks, the API still refuses the paid page`, async () => {
          await page.locator("nav.nav[data-plan-access=failed]").first().waitFor({ timeout: 15000 });
          ok(await page.locator("nav.nav [data-locked]").count() === 0, "no locks guessed");
          await page.evaluate(async () => (await import(document.querySelector("script[type=module]").src)).navigate("inventory"));
          await page.locator("[data-access-state=plan]").waitFor();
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
      await page.goto(origin);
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
