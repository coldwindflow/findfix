"use strict";
// FINDFIX-SYS02-FOUNDER-PX-V2 visual evidence. LOCAL test environment, real backend, synthetic data only (disposable database).
//   node --env-file=.env scripts/sys02-px-v2-shots.js <outdir>
// Every screen is captured as the person first sees it (viewport, no scrolling, nothing hidden) and, where the page is long, also as a
// full page. The same script runs on the active release (before) and on the candidate (after); screens that do not exist yet are noted.
const path = require("node:path"), fs = require("node:fs"); const ROOT = process.cwd(); const out = path.resolve(process.argv[2]); fs.mkdirSync(out, { recursive: true });
const { withTestDatabase } = require(path.join(ROOT, "scripts/test-database"));
withTestDatabase(async () => {
  const { Client } = require(path.join(ROOT, "node_modules/pg")); const { harness } = require(path.join(ROOT, "test/integration/helpers"));
  const { chromium } = require(path.join(ROOT, "node_modules/@playwright/test")); const { config } = require(path.join(ROOT, "server/config"));
  const { go } = require(path.join(ROOT, "scripts/lib/nav"));
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL }); admin.on("error", () => {}); await admin.connect();
  const h = await harness(); const origin = config().origin; const browser = await chromium.launch(); const notes = [];
  const sha = require("node:child_process").execSync("git rev-parse --short HEAD").toString().trim();
  notes.push(`LOCAL test environment · commit ${sha} · synthetic data · ${new Date().toISOString()}`);
  try {
    const f = await require(path.join(ROOT, "scripts/lib/px-fixtures")).buildFixtures({ admin, h });
    // Synthetic document identity for the candidate screens (skipped on the active release, which has no such API).
    const crypto = require("node:crypto");
    const call = (m, u, b, who) => h.request(m, u, b, who, { "Idempotency-Key": crypto.randomUUID() });
    const zlib = require("node:zlib");
    const png = (w, hh) => { const t = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; }); const crc = (b) => { let c = 0xffffffff; for (const x of b) c = t[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
      const ch = (ty, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(ty), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
      const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(hh, 4); ih[8] = 8; const raw = Buffer.alloc((w + 1) * hh, 255);
      for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) if (Math.abs(y - hh / 2 - 14 * Math.sin(x / 11)) < 2.2) raw[y * (w + 1) + 1 + x] = 25;
      return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ch("IHDR", ih), ch("IDAT", zlib.deflateSync(raw)), ch("IEND", Buffer.alloc(0))]); };
    const fv0 = (await call("GET", "/api/business-profile", undefined, f.ops)).data.finance_version;
    const sig = await call("POST", "/api/business-profile/images/signature", { version: fv0, content_type: "image/png", data_base64: png(240, 70).toString("base64") }, f.ops);
    if (sig.status === 201) {
      const prof = (await call("GET", "/api/business-profile", undefined, f.ops)).data;
      await call("PUT", "/api/business-profile", { version: prof.version, finance_version: prof.finance_version, legal_name: "บริษัท ร้านแอร์มืออาชีพ (ทดสอบ) จำกัด", tax_id: "1101700230708", branch_code: "00000" }, f.ops);
      // details first, then the owner confirms that exact saved set (FINDFIX-SYS02-FOUNDER-PX-V2-CLOSURE)
      const named = (await call("PUT", "/api/business-profile/signatory", { version: (await call("GET", "/api/business-profile", undefined, f.ops)).data.finance_version, name: "สมชาย ตัวอย่าง", title: "กรรมการผู้จัดการ" }, f.ops)).data;
      await call("PUT", "/api/business-profile/signatory", { version: named.finance_version, sign_documents: true }, f.ops);
      const cust = (await call("POST", "/api/customers", { name: "ลูกค้าตัวอย่าง (สมมติ)", phone: "000-000-7007" }, f.ops)).data;
      const q = (await call("POST", "/api/quotations", { customer_id: cust.id, lines: [{ description: "ล้างแอร์ติดผนัง 12000 BTU (ข้อมูลสมมติ)", qty: 2, unit_satang: 80000 }] }, f.ops)).data;
      const get = async (u, file) => { const r = await fetch(origin + u, { headers: { Cookie: f.ops.cookie } }); fs.writeFileSync(path.join(out, file), Buffer.from(await r.arrayBuffer())); notes.push(`${file}: ${r.status} ${r.headers.get("content-type")}`); };
      await get("/api/document-preview?kind=INVOICE", "11-document-preview-sample.pdf");
      await get(`/api/documents/${q.id}/pdf`, "12-issued-quotation-with-signature.pdf");
    } else notes.push(`document identity API not available in this release (${sig.status})`);
    const open = async (who, w, height = 844) => { const ctx = await browser.newContext({ viewport: { width: w, height: w >= 1000 ? 900 : height }, locale: "th-TH", timezoneId: "Asia/Bangkok", deviceScaleFactor: 1 }); await ctx.addCookies([{ name: "ff_session", value: who.cookie.split("=")[1], url: origin }]); const pg = await ctx.newPage(); await pg.goto(origin + "/?login"); await pg.getByRole("navigation", { name: "เมนูหลัก" }).first().waitFor(); await pg.waitForTimeout(1800); return { ctx, pg }; };
    const shot = async (pg, name, full = false) => { await pg.screenshot({ path: path.join(out, `${name}.png`), fullPage: full }); };
    const both = async (pg, name) => { await shot(pg, `${name}-view`); await shot(pg, `${name}-full`, true); };
    const step = async (label, fn) => { try { await fn(); } catch (e) { notes.push(`${label}: NOT CAPTURED (${String(e.message).split("\n")[0]})`); } };
    for (const w of [390, 1440]) {
      // 1 new business dashboard, 3 after closing the guide, 5 guided step
      await step(`dash-new-${w}`, async () => { const { ctx, pg } = await open(f.fresh, w); await both(pg, `01-dashboard-new-${w}`);
        const x = pg.locator("[data-guide-close]").first();
        if (await x.count()) await x.click(); else await pg.getByRole("button", { name: "ซ่อนคู่มือ" }).click();
        await pg.waitForTimeout(600); await both(pg, `03-dashboard-guide-closed-${w}`);
        await pg.reload(); await pg.getByRole("navigation", { name: "เมนูหลัก" }).first().waitFor(); await pg.waitForTimeout(1800); await shot(pg, `03b-dashboard-after-reload-${w}-view`);
        notes.push(`${w}: guide visible after close+reload = ${await pg.locator(".setup-guide:not(.is-dismissed)").count()}`); await ctx.close(); });
      await step(`guided-${w}`, async () => { const { ctx, pg } = await open(f.partial, w); await pg.locator(".setup-go").first().click(); await pg.waitForTimeout(1800); await both(pg, `05-guided-step-${w}`); await ctx.close(); });
      // 2 operating business dashboard (Business plan, real synthetic money)
      await step(`dash-ops-${w}`, async () => { const { ctx, pg } = await open(f.ops, w); await pg.waitForTimeout(800); await both(pg, `02-dashboard-operating-${w}`); await ctx.close(); });
      // 4 navigation and upgrade discovery (Free owner)
      await step(`nav-${w}`, async () => { const { ctx, pg } = await open(f.freebiz, w);
        if (w >= 900 && await pg.locator(".sidebar .upgrade-card .upgrade-more").count()) { await pg.locator(".sidebar .upgrade-card .upgrade-more").click(); await pg.waitForTimeout(500); await shot(pg, `04b-upgrade-dialog-${w}-view`); await pg.keyboard.press("Escape"); await pg.waitForTimeout(300); }
        if (w < 900) { await pg.getByRole("navigation", { name: "เมนูหลัก" }).getByRole("button", { name: "เพิ่มเติม", exact: true }).click(); await pg.locator(".more-sheet").waitFor(); await pg.waitForTimeout(500); await shot(pg, `04-more-menu-${w}-view`);
          await pg.locator("dialog[open]").evaluate((d) => { d.style.maxHeight = "none"; }).catch(() => {}); await pg.locator("dialog[open]").screenshot({ path: path.join(out, `04-more-menu-${w}-sheet.png`) }); }
        else { await shot(pg, `04-navigation-${w}-view`); await pg.locator(".sidebar").screenshot({ path: path.join(out, `04-sidebar-${w}.png`) }); }
        await ctx.close(); });
      // 6 business settings (identity), 7 hours, 8 service areas
      await step(`settings-${w}`, async () => { const { ctx, pg } = await open(f.ops, w); await go(pg, "ตั้งค่ากิจการ"); await pg.waitForTimeout(2200); await both(pg, `06-business-settings-${w}`);
        const tab = pg.getByRole("tab", { name: "พื้นที่ให้บริการ" }); await tab.click(); await pg.waitForTimeout(2500); await both(pg, `08-service-areas-${w}`); await ctx.close(); });
      await step(`hours-${w}`, async () => { const { ctx, pg } = await open(f.ops, w); await go(pg, "เวลาทำงานและการรับจอง"); await pg.waitForTimeout(2200); await both(pg, `07-working-hours-${w}`); await ctx.close(); });
      // 9 identity in the finance page (before: duplicate issuer form), 10 signatory, 11 document header preview
      await step(`finance-${w}`, async () => { const { ctx, pg } = await open(f.ops, w); await go(pg, "การเงินและเอกสาร"); await pg.waitForTimeout(1500);
        const t = pg.getByRole("tab", { name: /ตั้งค่าเอกสาร|ตั้งค่า/ }).first(); if (await t.count()) { await t.click(); await pg.waitForTimeout(1500); }
        await both(pg, `09-finance-document-settings-${w}`); await ctx.close(); });
      await step(`identity-${w}`, async () => { const { ctx, pg } = await open(f.ops, w); await go(pg, "ตั้งค่ากิจการ"); await pg.waitForTimeout(1500);
        const t = pg.getByRole("tab", { name: "ข้อมูลเอกสาร" }); if (!(await t.count())) throw new Error("no document identity tab in this release");
        await t.click(); await pg.waitForTimeout(2200); await pg.locator("[data-image=signature] img").waitFor({ timeout: 8000 }).catch(() => {}); await pg.waitForTimeout(300); await both(pg, `10-document-identity-signatory-${w}`);
        const p = pg.locator("[data-doc-preview]").first(); if (await p.count()) { await p.scrollIntoViewIfNeeded(); await pg.waitForTimeout(400); await shot(pg, `11-document-header-preview-${w}-view`); }
        await ctx.close(); });
    }
    // 894 intermediate: navigation only
    await step("nav-894", async () => { const { ctx, pg } = await open(f.freebiz, 894); await shot(pg, "04-navigation-894-view"); await pg.locator(".sidebar").screenshot({ path: path.join(out, "04-sidebar-894.png") }); await ctx.close(); });
  } catch (e) { console.error("SHOTS ERROR", e); process.exitCode = 1; }
  fs.writeFileSync(path.join(out, "notes.txt"), notes.join("\n") + "\n"); console.log(notes.join("\n"));
  await browser.close(); await h.close(); await admin.end();
}).catch((e) => { console.error(e); process.exit(1); });
