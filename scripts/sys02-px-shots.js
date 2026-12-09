"use strict";
// Before/after screenshots for FINDFIX-SYS02-PRODUCT-EXPERIENCE-001 (synthetic fixtures, disposable DB).  node --env-file=.env scripts/sys02-px-shots.js <outdir>
const path = require("node:path"), fs = require("node:fs"); const ROOT = process.cwd(); const out = path.resolve(process.argv[2]); fs.mkdirSync(out, { recursive: true });
const { withTestDatabase } = require(path.join(ROOT, "scripts/test-database"));
withTestDatabase(async () => {
  const { Client } = require(path.join(ROOT, "node_modules/pg")); const { harness } = require(path.join(ROOT, "test/integration/helpers"));
  const { chromium } = require(path.join(ROOT, "node_modules/@playwright/test")); const { config } = require(path.join(ROOT, "server/config"));
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL }); admin.on("error", () => {}); await admin.connect();
  const h = await harness(); const origin = config().origin; const browser = await chromium.launch();
  try {
    const f = await require(path.join(ROOT, "scripts/lib/px-fixtures")).buildFixtures({ admin, h });
    const view = async (pg, key, section) => { await pg.evaluate(async ([k, s]) => (await import(document.querySelector("script[type=module]").src)).navigate(k, s ? { section: s } : {}), [key, section]); await pg.waitForTimeout(1200); };
    const login = async (pg, who) => { await admin.query("DELETE FROM auth_limits"); await pg.goto(origin + "/?login"); await pg.getByLabel("อีเมล").fill(who.email); await pg.getByLabel("รหัสผ่าน").fill(who.password);
      await pg.locator(".au-form").getByRole("button", { name: "เข้าสู่ระบบ" }).click(); await pg.waitForSelector("nav"); await pg.waitForTimeout(1500); };
    for (const [label, w, hh, dpr] of [["1440", 1440, 900, 1], ["390", 390, 844, 2]]) {
      const shot = async (pg, name, full = true) => pg.screenshot({ path: path.join(out, `${name}-${label}.png`), fullPage: full });
      const run = async (who, fn) => { const ctx = await browser.newContext({ viewport: { width: w, height: hh }, deviceScaleFactor: dpr, locale: "th-TH", timezoneId: "Asia/Bangkok" }); const pg = await ctx.newPage(); await login(pg, who); try { await fn(pg); } finally { await ctx.close(); } };
      await run(f.fresh, async (pg) => { await shot(pg, "01-dashboard-new"); await view(pg, "settings"); await shot(pg, "05-settings-new"); });
      await run(f.partial, async (pg) => { await shot(pg, "02-dashboard-partial"); await view(pg, "hours"); await shot(pg, "06-scheduling");
        const adv = pg.locator("details").first(); if (await adv.count()) { await pg.locator("details:not([open]) > summary").evaluateAll((s) => s.forEach((x) => x.click())); await pg.waitForTimeout(300); await shot(pg, "07-scheduling-advanced"); }
        await view(pg, "settings", "areas"); await shot(pg, "08-areas-partial"); });
      await run(f.ops, async (pg) => { await shot(pg, "03-dashboard-operating-owner");
        if (w < 600) { const more = pg.getByRole("navigation", { name: "เมนูหลัก" }).getByRole("button", { name: "เพิ่มเติม", exact: true }); if (await more.isVisible()) { await more.click(); await pg.waitForTimeout(400); await shot(pg, "10-menu-business", false); await pg.keyboard.press("Escape"); } }
        else await pg.locator("nav").first().screenshot({ path: path.join(out, `10-menu-business-${label}.png`) });
        await view(pg, "settings", "areas"); await shot(pg, "09-areas-operating"); });
      await run(f.ops.accountant, async (pg) => { await shot(pg, "04-dashboard-accountant"); });
      await run(f.ops.dispatcher, async (pg) => { await shot(pg, "04-dashboard-dispatcher"); });
      await run(f.freebiz, async (pg) => { await shot(pg, "03-dashboard-free-with-revenue");
        if (w < 600) { const more = pg.getByRole("navigation", { name: "เมนูหลัก" }).getByRole("button", { name: "เพิ่มเติม", exact: true }); if (await more.isVisible()) { await more.click(); await pg.waitForTimeout(400); await shot(pg, "11-menu-free", false); await pg.keyboard.press("Escape"); } }
        else await pg.locator("nav").first().screenshot({ path: path.join(out, `11-menu-free-${label}.png`) });
        await view(pg, "analytics"); await shot(pg, "12-free-locked-analytics"); });
      console.log("done", label);
    }
  } catch (e) { console.error("SHOTS ERROR", e); process.exitCode = 1; }
  await browser.close(); await h.close(); await admin.end();
}).catch((e) => { console.error(e); process.exit(1); });
