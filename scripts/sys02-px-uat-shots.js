"use strict";
// FINDFIX-SYS02-PX-UAT-CLOSURE before/after evidence (LOCAL test environment, synthetic data, real backend).  node --env-file=.env scripts/sys02-px-uat-shots.js <outdir>
const path = require("node:path"), fs = require("node:fs"); const ROOT = process.cwd(); const out = path.resolve(process.argv[2]); fs.mkdirSync(out, { recursive: true });
const { withTestDatabase } = require(path.join(ROOT, "scripts/test-database"));
withTestDatabase(async () => {
  const { Client } = require(path.join(ROOT, "node_modules/pg")); const { harness } = require(path.join(ROOT, "test/integration/helpers"));
  const { chromium } = require(path.join(ROOT, "node_modules/@playwright/test")); const { config } = require(path.join(ROOT, "server/config"));
  const { go } = require(path.join(ROOT, "scripts/lib/nav"));
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL }); admin.on("error", () => {}); await admin.connect();
  const h = await harness(); const origin = config().origin; const browser = await chromium.launch(); const notes = [];
  try {
    const f = await require(path.join(ROOT, "scripts/lib/px-fixtures")).buildFixtures({ admin, h });
    const open = async (who, w) => { const ctx = await browser.newContext({ viewport: { width: w, height: 844 }, locale: "th-TH", timezoneId: "Asia/Bangkok" }); await ctx.addCookies([{ name: "ff_session", value: who.cookie.split("=")[1], url: origin }]); const pg = await ctx.newPage(); await pg.goto(origin + "/?login"); await pg.getByRole("navigation", { name: "เมนูหลัก" }).first().waitFor(); await pg.waitForTimeout(1200); return { ctx, pg }; };
    const shot = (pg, name, full = true) => pg.screenshot({ path: path.join(out, name + ".png"), fullPage: full });
    // A: Free after-sales
    for (const w of [390, 1440]) { const { ctx, pg } = await open(f.freebiz, w); await go(pg, "หลังการขาย"); await pg.waitForTimeout(1500); await shot(pg, `A-free-after-sales-${w}`); notes.push(`A ${w}: ` + (await pg.locator("#main").innerText()).replace(/\s+/g, " ").slice(0, 160)); await ctx.close(); }
    // B: unsaved settings then leave
    { const { ctx, pg } = await open(f.ops, 1440); await go(pg, "ตั้งค่ากิจการ"); await pg.waitForFunction(() => !document.querySelector(".settings-page select[name=province_code]")?.disabled);
      await pg.locator(".settings-page [name=legal_name]").fill("ร่างที่ยังไม่บันทึก"); await shot(pg, "B-draft-before-leave-1440", false);
      await go(pg, "ภาพรวม"); await pg.waitForTimeout(800); const dlg = await pg.locator("dialog[open]").count(); notes.push("B: dialog after leaving = " + dlg);
      if (dlg) { await shot(pg, "B-unsaved-dialog-1440", false); await pg.locator("dialog[open]").getByRole("button", { name: "กลับไปแก้ไขต่อ" }).click(); await pg.waitForTimeout(400); }
      else { await go(pg, "ตั้งค่ากิจการ"); await pg.waitForTimeout(1200); } notes.push("B: draft kept = " + (await pg.locator(".settings-page [name=legal_name]").inputValue() === "ร่างที่ยังไม่บันทึก")); await shot(pg, "B-draft-lost-1440", false); await ctx.close(); }
    // C: first job without a technician
    for (const w of [390, 1440]) { const { ctx, pg } = await open(f.notech, w); await pg.getByRole("button", { name: "＋ สร้างงาน" }).first().click(); await pg.waitForTimeout(1200);
      await pg.getByRole("button", { name: "ถัดไป: เลือกเวลา" }).click().catch(() => {}); await pg.waitForTimeout(800);
      await pg.locator(".date-chip").nth(1).click().catch(() => {}); await pg.waitForTimeout(1500); await shot(pg, `C-first-job-no-tech-${w}`); notes.push(`C ${w}: ` + (await pg.locator(".slot-grid").innerText().catch(() => "")).replace(/\s+/g, " ")); await ctx.close(); }
    // D: hours bar on a phone, sidebar at 894, duplicate progress in guided setup
    { const { ctx, pg } = await open(f.ops, 390); await go(pg, "เวลาทำงานและการรับจอง"); await pg.getByLabel("วันหรือข้อยกเว้น").selectOption("w1"); await pg.getByLabel("รูปแบบเวลา").selectOption("ranges");
      const b = await pg.locator(".hours-actions").boundingBox(); const nb = await pg.locator("nav.nav").first().boundingBox(); notes.push(`D3: bar ${Math.round(b.height)}px = ${Math.round(b.height * 100 / 844)}% of 844; bar+bottom menu ${Math.round((b.height + (nb ? nb.height : 0)) * 100 / 844)}%`); await shot(pg, "D3-hours-bar-390", false);
      notes.push("D1: booking controls link on hours page = " + (await pg.getByRole("button", { name: /การรับจอง|เปิด \/ ปิด/ }).count())); await ctx.close(); }
    { const { ctx, pg } = await open(f.freebiz, 894); const clipped = await pg.locator(".sidebar .nav-lock").evaluateAll((ls) => ls.filter((l) => { const r = l.getBoundingClientRect(), b = l.closest("button").getBoundingClientRect(); return r.right > b.right + 0.5 || l.scrollWidth > l.clientWidth + 0.5; }).length);
      notes.push(`D2: clipped plan badges at 894px = ${clipped}`); await pg.locator(".sidebar nav.nav").evaluate((n) => { n.scrollTop = n.scrollHeight; n.closest(".sidebar").scrollTop = 1e6; }); await pg.locator(".sidebar").screenshot({ path: path.join(out, "D2-sidebar-894.png") }); await ctx.close(); }
    { const { ctx, pg } = await open(f.fresh, 390); await pg.locator(".setup-go").click(); await pg.waitForTimeout(1500); notes.push("D4: progress blocks on the settings step = " + (await pg.locator(".setup-bar, .settings-progress:not(:empty)").count())); await shot(pg, "D4-guided-settings-390", false); await ctx.close(); }
  } catch (e) { console.error("UAT SHOTS ERROR", e); process.exitCode = 1; }
  fs.writeFileSync(path.join(out, "notes.txt"), notes.join("\n") + "\n"); console.log(notes.join("\n"));
  await browser.close(); await h.close(); await admin.end();
}).catch((e) => { console.error(e); process.exit(1); });
