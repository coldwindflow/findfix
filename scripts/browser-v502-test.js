"use strict";
// FF-V5-02 browser acceptance on a disposable database with SYNTHETIC providers only (scripts/lib/mp-fixture.js): public entry (/ -> Marketplace
// for a visitor, sign-in at /?login), Marketplace service listings with their shops (search by tag/shop/@username, category, area), the storefront
// as a business profile (cover, posts, services, no invented reviews, confirm-first booking), and the owner's storefront editor (username, theme,
// cover, post, preview, publish). Desktop 1440 and phone 390; no horizontal overflow; no page errors.
const { chromium } = require("@playwright/test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { config } = require("../server/config");
const { seedMarketplace, png } = require("./lib/mp-fixture");
const nav = require("./lib/nav");

let passed = 0;
const check = (name, ok, detail = "") => { assert.ok(ok, `${name} ${detail}`); passed++; console.log(`  ok  ${name}`); };
async function run() {
  process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
  delete process.env.FINDFIX_PUBLIC_INSTANT_BOOKING;
  const origin = config().origin;
  const dir = path.resolve(process.env.FF_EVIDENCE_DIR || "docs/evidence/v5-02");
  fs.mkdirSync(dir, { recursive: true });
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL }); await admin.connect();
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  const req = (m, p, b, s, hdr = {}) => h.request(m, p, b, s, { "Idempotency-Key": crypto.randomUUID(), ...hdr });
  const must = async (m, p, b, s, st = 200) => { const r = await req(m, p, b, s); assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(r.data)}`); return r.data; };
  const watch = (page) => { page.on("pageerror", (e) => errors.push(`${page.url()}: ${e.message}`)); return page; };
  const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  try {
    await admin.query("DELETE FROM auth_limits");
    const fx = await seedMarketplace({ req, admin, tag: "v5", second: true });
    const P1 = fx.providers.find((p) => p.key === "p1"), P6 = fx.providers.find((p) => p.key === "p6");
    await must("PUT", `/api/marketplace/services/${P1.tenant.service.id}`, { mode: "REQUEST_QUOTATION", published: true, category_id: fx.categories.aircon, headline: "ล้างแอร์ผนังถึงบ้าน ตรวจน้ำยาฟรี", tags: ["แอร์ไม่เย็น", "น้ำแอร์หยด"], price_kind: "STARTING" }, P1.tenant.owner);
    await must("PUT", `/api/marketplace/services/${P6.tenant.service.id}`, { mode: "REQUEST_QUOTATION", published: true, category_id: fx.categories.aircon, price_kind: "QUOTE_ONLY" }, P6.tenant.owner);
    const uname = "somchai-air";
    await must("PUT", "/api/branding", { display_name: "สมชายแอร์เซอร์วิส", contact_phone: "0200000000", contact_email: "shop@example.test", address: "99 ถนนสมมติ กรุงเทพ", tagline: "ล้าง ซ่อม ติดตั้งแอร์ โดยทีมช่างประจำ" }, P1.tenant.owner).catch(() => null);
    await must("PUT", "/api/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true, headline: "ทีมช่างแอร์ประจำร้าน", description: "รับล้างและซ่อมแอร์บ้านและคอนโด\nนัดหมายผ่านปฏิทินของร้าน", username: uname, theme: "white" }, P1.tenant.owner);
    await must("POST", "/api/storefront/cover", { content_type: "image/png", data_base64: png(1200, 400, [12, 63, 134]).toString("base64") }, P1.tenant.owner, 201);
    await must("POST", "/api/storefront/posts", { body: "เปิดคิวล้างแอร์เดือนนี้ เลือกเวลาที่สะดวกแล้วส่งคำขอได้เลย" }, P1.tenant.owner, 201);

    // 1. Public entry
    {
      const page = watch(await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage());
      await page.goto(origin + "/");
      await page.waitForURL(/\/marketplace\.html/, { timeout: 20000 });
      check("visitor at / lands on the Marketplace (no sign-in wall)", new URL(page.url()).pathname === "/marketplace.html");
      await page.goto(origin + "/?login");
      await page.locator(".au-card").waitFor({ timeout: 20000 });
      check("business/technician/customer sign-in stays at /?login", await page.locator("[name=email]").isVisible());
      await page.context().close();
    }
    // 2. Marketplace (phone + desktop)
    for (const [label, viewport] of [["390", { width: 390, height: 844 }], ["1440", { width: 1440, height: 900 }]]) {
      const page = watch(await (await browser.newContext({ viewport, locale: "th-TH" })).newPage());
      await page.goto(origin + "/marketplace.html");
      await page.locator(`.mpv2-card[data-provider="${P1.slug}"]`).waitFor({ timeout: 20000 });
      const card = page.locator(`.mpv2-card[data-provider="${P1.slug}"]`);
      const text = await card.innerText();
      check(`${label} listing shows the service with its shop: name, @username, price, real-review state (test-data labelling: test/isolated/public-trust)`, text.includes("ล้างแอร์") && text.includes(`@${P1.slug}`) && /เริ่มต้น/.test(text) && text.includes("ยังไม่มีรีวิว"), text.replace(/\s+/g, " ").slice(0, 200));
      check(`${label} quote-only service states no price`, (await page.locator(`.mpv2-card[data-provider="${P6.slug}"] .mpv2-card__price`).innerText()).includes("ประเมินราคา"));
      check(`${label} shop with a storefront links to it`, (await card.locator(".mpv2-shop__text a").getAttribute("href")) === `/s/${uname}`);
      const P3 = fx.providers.find((p) => p.key === "p3");
      await page.locator(`[data-shop="${P3.slug}"]`).waitFor({ timeout: 15000 });
      check(`${label} shops without a published service are still found in the shops section (directory data)`, (await page.locator(`[data-shop="${P3.slug}"]`).getAttribute("href")) === `#/p/${P3.slug}` && (await page.locator(`.mpv2-shops [data-shop="${P1.slug}"]`).count()) === 0);
      check(`${label} no FindFix Direct or promoted section without platform configuration`, await page.locator(".mpv2-direct").isHidden() && await page.locator(".mpv2-promoted").isHidden());
      check(`${label} hero, categories and search use the approved assets`, (await page.locator(".ffv2-banner--primary .ffv2-banner__slide:not([hidden]) .ffv2-banner__photo").count()) === 1 && (await page.locator(".mpv2-cats .ffv2-cat svg").count()) > 0 && (await page.locator("header img[src*='/v2/brand/']").count()) === 1);
      const wide = await page.evaluate(() => [...document.querySelectorAll("body *")].filter((n) => n.getBoundingClientRect().right > innerWidth + 1).slice(0, 6).map((n) => n.tagName + "." + String(n.className).slice(0, 40) + ":" + Math.round(n.getBoundingClientRect().right)));
      await page.screenshot({ path: path.join(dir, `marketplace-home-${label}.png`), fullPage: true });
      check(`${label} no horizontal overflow`, await noOverflow(page), JSON.stringify(wide));
      await page.screenshot({ path: path.join(dir, `marketplace-home-${label}.png`), fullPage: true });
      await page.locator("#mpv2-q").fill("น้ำแอร์หยด"); await page.keyboard.press("Enter");
      await page.waitForFunction(() => /ผลการค้นหา/.test(document.querySelector(".mpv2-count")?.textContent || ""));
      await page.waitForTimeout(400);
      const found = await page.locator(".mpv2-list .mpv2-card").evaluateAll((cs) => cs.map((c) => c.dataset.provider));
      check(`${label} search by tag: the shop that tagged it first, then shops in the category the symptom suggests`, found[0] === P1.slug, JSON.stringify(found));
      check(`${label} a search offers the request path (shop assesses and quotes)`, await page.locator(".mpv2-suggest__main").isVisible());
      await page.locator("#mpv2-q").fill(`@${P6.slug}`); await page.keyboard.press("Enter");
      await page.waitForTimeout(800);
      check(`${label} search by @username`, (await page.locator(".mpv2-list .mpv2-card").evaluateAll((cs) => cs.map((c) => c.dataset.provider))).every((s) => s === P6.slug));
      await page.locator("#mpv2-q").fill(""); await page.keyboard.press("Enter"); await page.waitForTimeout(600);
      await page.locator(".mpv2-area-select").selectOption("phuket"); await page.waitForTimeout(800);
      check(`${label} area filter`, (await page.locator(`.mpv2-card[data-provider="${P1.slug}"]`).count()) === 0);
      await page.locator(".mpv2-area-select").selectOption(""); await page.waitForTimeout(600);
      if (label === "390") await page.screenshot({ path: path.join(dir, "marketplace-search-390.png"), fullPage: true });
      await page.context().close();
    }
    // 3. Storefront
    for (const [label, viewport] of [["390", { width: 390, height: 844 }], ["1440", { width: 1440, height: 900 }]]) {
      const page = watch(await (await browser.newContext({ viewport, locale: "th-TH" })).newPage());
      await page.goto(`${origin}/@${uname}`);
      await page.locator("#sf-name").waitFor({ timeout: 20000 });
      const html = await page.content();
      const s = await page.evaluate(() => ({ cover: (() => { const i = document.querySelector(".sf-cover img"); return i && i.complete && i.naturalWidth > 0; })(), name: document.querySelector("#sf-name").textContent, handle: document.querySelector(".sf-handle").textContent }));
      check(`${label} storefront at /@username: cover, name, @username`, s.cover && s.name.includes("สมชายแอร์") && s.handle === `@${uname}`, JSON.stringify(s));
      check(`${label} services, post, contacts and share on the page`, html.includes("ล้างแอร์") && html.includes("เปิดคิวล้างแอร์เดือนนี้") && (await page.locator("[data-share]").count()) === 1 && html.includes("tel:0200000000"));
      check(`${label} trust is real only: no reviews yet, real follower count`, html.includes("ยังไม่มีรีวิว") && (await page.locator("[data-followers='0']").count()) === 1);
      check(`${label} booking is a request the shop confirms (FF-V5-03): sign-up leads to a request, never an instant booking`, (await page.locator("[data-booking='request']").count()) === 1 && (await page.locator("#store-signup").count()) === 1 && (await page.locator("#store-signup button[type=submit]").innerText()).includes("ส่งคำขอจอง"));
      check(`${label} storefront has no horizontal overflow`, await noOverflow(page));
      await page.screenshot({ path: path.join(dir, `storefront-${label}.png`), fullPage: true });
      await page.context().close();
    }
    // 4. Owner editor: username/theme saved, post created, preview opens
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "th-TH" });
      await ctx.addCookies([{ name: "ff_session", value: P1.tenant.owner.cookie.split("=")[1], url: origin, httpOnly: true, sameSite: "Strict" }]);
      const page = watch(await ctx.newPage());
      await page.goto(origin + "/?login");
      await nav.go(page, "หน้าร้านของฉัน");
      await page.locator("[data-store-state]").waitFor({ timeout: 20000 });
      check("owner sees the storefront as published with its short link", (await page.locator("[data-store-state]").getAttribute("data-store-state")) === "published" && (await page.locator("[data-store-link]").inputValue()).endsWith(`/@${uname}`));
      await page.locator('input[name="sf-theme"][value="green"]').check();
      await page.getByRole("button", { name: "บันทึกหน้าร้าน" }).click();
      await page.locator("[data-store-state]").waitFor();
      await page.waitForTimeout(600);
      check("theme saved for real", (await must("GET", "/api/storefront/settings", undefined, P1.tenant.owner)).theme === "green");
      const [preview] = await Promise.all([ctx.waitForEvent("page"), page.locator("[data-store-preview]").click()]);
      await preview.waitForLoadState();
      check("preview opens the page as customers see it", (await preview.locator("[data-preview]").count()) === 1 && (await preview.content()).includes("sf-theme-green"));
      await preview.close();
      await page.getByRole("tab", { name: "โพสต์" }).click();
      await page.locator("textarea[name=post_body]").fill("โพสต์จากหน้าจัดการร้าน");
      await page.getByRole("button", { name: "โพสต์", exact: true }).click();
      await page.waitForFunction(() => (document.querySelector("[data-posts]")?.textContent || "").includes("โพสต์จากหน้าจัดการร้าน"), null, { timeout: 15000 }).catch(() => {});
      await page.screenshot({ path: path.join(dir, "owner-storefront-posts-1440.png"), fullPage: true });
      check("owner post saved and listed", (await page.locator("[data-posts]").innerText()).includes("โพสต์จากหน้าจัดการร้าน"));
      await page.screenshot({ path: path.join(dir, "owner-storefront-posts-1440.png"), fullPage: true });
      await page.getByRole("tab", { name: "หน้าร้านออนไลน์" }).click();
      await page.locator("[data-store-state]").waitFor();
      await page.screenshot({ path: path.join(dir, "owner-storefront-1440.png"), fullPage: true });
      await ctx.close();
    }
    check("no page errors", errors.length === 0, errors.join("; "));
  } finally {
    await browser.close(); await admin.end(); await h.close();
  }
  console.log(`FF-V5-02 browser PASS (${passed} checks)`);
}
withTestDatabase(run).catch((e) => { console.error(e); process.exit(1); });
