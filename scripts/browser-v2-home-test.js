"use strict";
// FF-V2-B12: Customer Home (White Premium) in a real browser on a disposable database with SYNTHETIC data only.
// Real data path: a business with services in several categories, a second business (isolation), a signed-in customer with a profile and a place,
// the business contact, an owner-authorized campaign configuration. Checks layout at 320/390/768/1024/1440, approved assets, category mapping, motion
// lifecycle (one decorative effect, cleanup on route change, none with reduced motion), keyboard, focus, labels, overflow and tenant isolation.
const { chromium } = require("@playwright/test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { config } = require("../server/config");
const { auditPage } = require("./lib/browser-audit");

let passed = 0;
const check = (name, ok, detail = "") => { assert.ok(ok, `${name} ${detail}`); passed++; console.log(`  ok  ${name}`); };
async function run() {
  process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
  const origin = config().origin;
  const dir = path.resolve(process.env.FF_EVIDENCE_DIR || "docs/evidence/v2-b12");
  fs.mkdirSync(dir, { recursive: true });
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL }); await admin.connect();
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  const must = async (m, p, b, s, st) => { const r = await h.request(m, p, b, s, { "Idempotency-Key": crypto.randomUUID() }); assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(r.data)}`); return r.data; };
  const prior = (await admin.query("SELECT value FROM platform_settings WHERE key='customer_home_campaigns'")).rows[0]?.value;
  try {
    // ---- business A with real services in several categories; business B with a service A does not have (isolation)
    const owner = await h.register("v2a");
    for (const [name, price] of [["ล้างแอร์ผนัง", 65000], ["ซ่อมท่อประปารั่ว", 80000], ["ติดตั้งปลั๊กไฟ", 45000], ["ทำความสะอาดบ้าน", 150000], ["ทาสีผนังห้อง", 300000], ["ซ่อมแซมทั่วไป", 50000], ["ตรวจเช็กบ้านก่อนรับโอน", 250000]])
      await must("POST", "/api/services", { name, price_satang: price, first_min: 60, additional_min: 30 }, owner, 201);
    const other = await h.register("v2b");
    await must("POST", "/api/services", { name: "กำจัดปลวก B-only", price_satang: 99900, first_min: 60, additional_min: 30 }, other, 201);
    const customer = await h.invite(owner, "customer", "v2-customer");
    await must("POST", "/api/customer-profile", { name: "คุณลูกค้าสังเคราะห์", phone: "0000000001" }, customer, 201);
    await must("POST", "/api/sites", { name: "บ้านทดสอบ", address: "99 ถนนสมมติ กรุงเทพ" }, customer, 201);
    await admin.query("INSERT INTO tenant_branding(tenant_id,display_name,contact_phone,contact_email) VALUES($1,'ร้านสังเคราะห์ เอ','0000000001','shop@example.test') ON CONFLICT(tenant_id) DO UPDATE SET contact_phone=EXCLUDED.contact_phone,contact_email=EXCLUDED.contact_email,display_name=EXCLUDED.display_name", [owner.tenant_id]);
    // ---- owner-authorized campaigns: two primary (aircon offered, pest NOT offered by A), one secondary (cleaning offered)
    const campaigns = [
      { placement: "primary", asset: "BN-001", category: "aircon", copy: { eyebrow: "บริการแอร์", headline: "ล้างแอร์บ้าน", highlight: "สะอาด เย็น", description: "บริการโดยช่างของร้าน", cta: "ดูบริการแอร์" } },
      { placement: "primary", asset: "BN-012", category: "pest", copy: { headline: "กำจัดปลวก", cta: "ดู" } },
      { placement: "secondary", asset: "PROMO-003", category: "cleaning", copy: { eyebrow: "บริการดูแลบ้าน", headline: "บ้านสะอาด น่าอยู่", description: "บริการทำความสะอาดบ้าน", cta: "ดูบริการ" } },
      { placement: "primary", asset: "BN-999", category: "aircon", copy: { headline: "invalid asset", cta: "x" } },
      { placement: "primary", asset: "BN-002", category: "plumbing", copy: { headline: "<b>html</b>", cta: "x" } },
    ];
    await admin.query("INSERT INTO platform_settings(key,value) VALUES('customer_home_campaigns',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify(campaigns)]);
    const api = (await h.request("GET", "/api/customer-campaigns", undefined, customer)).data;
    check("campaign API: only valid, owner-configured campaigns for categories THIS business offers", api.primary.length === 1 && api.primary[0].asset === "BN-001" && api.secondary.length === 1 && api.secondary[0].asset === "PROMO-003");
    const apiB = (await h.request("GET", "/api/customer-campaigns", undefined, other)).data;
    check("campaign API for business B (pest only): no air-con or cleaning campaign leaks across businesses", apiB.primary.length === 1 && apiB.primary[0].asset === "BN-012" && apiB.secondary.length === 0);

    const theme = (await h.request("GET", "/api/portal-theme", undefined, customer)).data;
    const open = async (viewport, { reduced = false, record = false } = {}) => {
      const ctx = await browser.newContext({ viewport, locale: "th-TH", timezoneId: "Asia/Bangkok", reducedMotion: reduced ? "reduce" : "no-preference", ...(record ? { recordVideo: { dir: path.join(dir, "video"), size: viewport } } : {}) });
      await ctx.addCookies([{ name: "ff_session", value: customer.cookie.split("=")[1], url: origin, httpOnly: true, sameSite: "Strict" }]);
      const page = await ctx.newPage();
      const broken = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => { if (m.type() === "error" && !/status of (40[1-4]|409|429)/.test(m.text())) errors.push(m.text()); });
      page.on("response", (r) => { if (r.url().includes("/assets/v2/") && r.status() >= 400) broken.push(r.url()); });
      await page.goto(origin + "/?login");
      await page.locator(".ffv2-home .ffv2-cat").first().waitFor({ timeout: 20000 });
      await page.waitForLoadState("networkidle");
      return { ctx, page, broken };
    };

    for (const [label, width, height] of [["320", 320, 720], ["390", 390, 844], ["768", 768, 1024], ["1024", 1024, 900], ["1440", 1440, 960]]) {
      const { ctx, page, broken } = await open({ width, height });
      const facts = await page.evaluate(() => {
        const logo = document.querySelector(".ffv2-home__header .ffv2-logo");
        const imgs = [...document.querySelectorAll(".ffv2-home img")].filter((i) => i.getBoundingClientRect().width > 0 && i.loading !== "lazy");
        return {
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          wide: [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1 && !e.closest(".ffv2-cards")).slice(0, 6).map((e) => e.tagName + "." + e.className + ":" + Math.round(e.getBoundingClientRect().right)),
          logoRatio: logo ? [logo.naturalWidth / logo.naturalHeight, logo.getBoundingClientRect().width / logo.getBoundingClientRect().height] : null,
          cats: [...document.querySelectorAll(".ffv2-cat")].map((b) => b.dataset.category),
          catSvgs: [...document.querySelectorAll(".ffv2-cat .ffv2-cat-icon svg")].length,
          cards: [...document.querySelectorAll(".ffv2-card strong")].map((s) => s.textContent),
          brokenImg: imgs.filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.src),
          slides: document.querySelectorAll(".ffv2-banner--primary .ffv2-banner__slide").length,
          secondary: !!document.querySelector(".ffv2-banner--secondary"),
          chat: !!document.querySelector('[aria-label="ติดต่อร้าน"]'),
          clipped: [...document.querySelectorAll(".ffv2-home h2, .ffv2-cat span:last-child, .ffv2-banner__title, .ffv2-card strong")].filter((e) => e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).overflow === "hidden").length,
        };
      });
      check(`${label}px: no horizontal overflow, no clipped Thai text`, !facts.overflow && facts.clipped === 0, JSON.stringify(facts));
      check(`${label}px: original logo keeps its proportions`, facts.logoRatio && Math.abs(facts.logoRatio[0] - facts.logoRatio[1]) < 0.05, JSON.stringify(facts.logoRatio));
      check(`${label}px: categories are exactly the business's offered categories (+ all services), approved icons inline`, JSON.stringify(facts.cats) === JSON.stringify(["plumbing", "electrical", "cleaning", "general-repair", "air-conditioning", "home-inspection", "painting", "all-services"]) && facts.catSvgs === facts.cats.length, JSON.stringify(facts.cats));
      check(`${label}px: recommended cards are this business's real services only`, facts.cards.length === 6 && !facts.cards.some((c) => c.includes("B-only")));
      check(`${label}px: hero + one authorized campaign slide and the authorized secondary banner`, facts.slides === 2 && facts.secondary, JSON.stringify([facts.slides, facts.secondary]));
      check(`${label}px: the contact control exists exactly when the business published a contact`, facts.chat === Boolean(theme.contact_phone || theme.contact_email));
      check(`${label}px: no broken image or asset path`, facts.brokenImg.length === 0 && broken.length === 0, JSON.stringify([facts.brokenImg, broken]));
      await page.screenshot({ path: path.join(dir, `customer-home-${label}.png`), fullPage: true });
      if (label === "390") {
        // bottom navigation: four approved tabs, Home active with the filled icon
        const tabs = await page.evaluate(() => [...document.querySelectorAll("nav.nav [data-nav]")].filter((b) => b.offsetParent).map((b) => [b.dataset.nav, b.getAttribute("aria-current")]).slice(0, 4));
        check("390px: bottom navigation is home/search/calendar/account with Home active", JSON.stringify(tabs.map((t) => t[0])) === JSON.stringify(["custhome", "custsearch", "jobs", "custaccount"]) && tabs[0][1] === "page", JSON.stringify(tabs));
        const audit = await auditPage(page);
        check("390px: structural + WCAG contrast audit (incl. unique IDs across every inline SVG instance)", audit.out.length === 0, audit.out.join(" | "));
        const refs = await page.evaluate(() => [...document.querySelectorAll(".ffv2 svg [fill^='url(#'], .ffv2 svg [stroke^='url(#']")].flatMap((n) => ["fill", "stroke"].map((a) => n.getAttribute(a) || "").filter((v) => v.startsWith("url(#")).map((v) => v.slice(5, -1))).filter((id) => !document.getElementById(id)));
        check("390px: every inline SVG reference points to its own namespaced definition", refs.length === 0, refs.join(","));
        // keyboard: the search field is reachable, focus is visible, Enter runs the real search view
        await page.locator(".ffv2-search__input").focus();
        const ring = await page.evaluate(() => getComputedStyle(document.activeElement.closest(".ffv2-search")).boxShadow);
        check("390px: search reachable with visible focus", ring !== "none");
        await page.keyboard.type("ประปา"); await page.keyboard.press("Enter");
        await page.locator("#main[data-view=custsearch] .ffv2-card").first().waitFor();
        const found = await page.locator("#main .ffv2-card strong").allInnerTexts();
        check("390px: search finds the plumbing service only", found.length === 1 && found[0] === "ซ่อมท่อประปารั่ว", JSON.stringify(found));
        await page.screenshot({ path: path.join(dir, "customer-search-390.png"), fullPage: true });
        await page.locator('nav.nav [data-nav="custaccount"]').first().click();
        await page.locator("#main[data-view=custaccount] .ffv2-linkrow").first().waitFor();
        await page.screenshot({ path: path.join(dir, "customer-account-390.png"), fullPage: true });
        await page.locator('nav.nav [data-nav="custhome"]').first().click();
        await page.locator(".ffv2-home .ffv2-cat").first().waitFor();
        // category tile opens the real search filtered to that category
        await page.locator('.ffv2-cat[data-category="painting"]').click();
        await page.locator("#main[data-view=custsearch] .ffv2-card").first().waitFor();
        check("390px: category tile filters the real service list", JSON.stringify(await page.locator("#main .ffv2-card strong").allInnerTexts()) === JSON.stringify(["ทาสีผนังห้อง"]));
      }
      await ctx.close();
    }

    // ---- motion: one decorative effect, played once on a visible campaign slide, cancelled by a route change; nothing with reduced motion
    {
      const { ctx, page } = await open({ width: 1280, height: 720 }, { record: true });
      await page.waitForTimeout(900); // the hero first (one-time decorative pass when visible), then the campaign slide
      await page.locator(".ffv2-banner--primary .ffv2-dot").nth(1).click();
      const playing = await page.waitForFunction(() => document.querySelector(".ffv2-banner--primary .ffv2-fx.is-playing") && document.getAnimations().length > 0, null, { timeout: 4000 }).then(() => true).catch(() => false);
      check("motion: selecting the air-con campaign plays its approved airflow effect once", playing);
      const concurrent = await page.evaluate(() => document.querySelectorAll(".ffv2-fx.is-playing").length);
      check("motion: at most one decorative effect at a time", concurrent <= 1);
      await page.evaluate(() => window.dispatchEvent(new Event("ffv2:route")));
      const after = await page.evaluate(() => ({ playing: document.querySelectorAll(".ffv2-fx.is-playing").length, anims: document.getAnimations().filter((a) => a.playState === "running" && a.effect?.target?.closest?.(".ffv2-fx")).length }));
      check("motion: a route change cancels it and restores the static state", after.playing === 0 && after.anims === 0, JSON.stringify(after));
      await page.locator(".ffv2-banner__pause").click(); // opt in before testing Pause
      await page.locator(".ffv2-banner__pause").click();
      await page.locator(".ffv2-banner--primary .ffv2-dot").nth(0).click(); await page.locator(".ffv2-banner--primary .ffv2-dot").nth(1).click();
      await page.waitForTimeout(400);
      check("motion: the user pause stops decorative motion", (await page.evaluate(() => document.querySelectorAll(".ffv2-fx.is-playing").length)) === 0);
      // resume and replay once so the recording shows the complete one-shot effect
      await page.locator(".ffv2-banner__pause").click();
      await page.locator(".ffv2-banner--primary .ffv2-dot").nth(0).click(); await page.waitForTimeout(700);
      await page.locator(".ffv2-banner--primary .ffv2-dot").nth(1).click(); await page.waitForTimeout(600);
      await page.screenshot({ path: path.join(dir, "customer-home-1280-campaign-airflow-midframe.png") });
      await page.waitForTimeout(1500);
      check("motion: after the one-shot effect the static state is restored (nothing left playing)", (await page.evaluate(() => document.querySelectorAll(".ffv2-fx.is-playing").length)) === 0);
      await page.screenshot({ path: path.join(dir, "customer-home-1280-campaign-slide.png") });
      const video = page.video();
      await ctx.close();
      if (video) fs.renameSync(await video.path(), path.join(dir, "motion-campaign-airflow.webm"));
      fs.rmSync(path.join(dir, "video"), { recursive: true, force: true });
      const reduced = await open({ width: 390, height: 844 }, { reduced: true });
      await reduced.page.locator(".ffv2-banner--primary .ffv2-dot").nth(1).click();
      await reduced.page.waitForTimeout(600);
      const r = await reduced.page.evaluate(() => ({ playing: document.querySelectorAll(".ffv2-fx.is-playing").length, anims: document.getAnimations().length, copy: !!document.querySelector(".ffv2-banner__slide:not([hidden]) .ffv2-btn") }));
      check("reduced motion: no decorative or entrance animation; copy and CTA fully available", r.playing === 0 && r.anims === 0 && r.copy, JSON.stringify(r));
      await reduced.ctx.close();
    }
    // ---- no configuration: only the multi-service hero with real copy, no secondary banner, no carousel controls
    await admin.query("DELETE FROM platform_settings WHERE key='customer_home_campaigns'");
    {
      const { ctx, page } = await open({ width: 390, height: 844 });
      const f = await page.evaluate(() => ({ slides: document.querySelectorAll(".ffv2-banner__slide").length, secondary: !!document.querySelector(".ffv2-banner--secondary"), controls: !!document.querySelector(".ffv2-banner__controls"), hero: document.querySelector(".ffv2-banner__title")?.textContent }));
      check("no campaign configured: hero only (real business copy), no fabricated promotion", f.slides === 1 && !f.secondary && !f.controls && /ให้เราช่วย/.test(f.hero), JSON.stringify(f));
      await page.screenshot({ path: path.join(dir, "customer-home-390-no-campaign.png"), fullPage: true });
      await ctx.close();
    }
    check("no page or console errors", errors.length === 0, errors.join(" | "));
    fs.writeFileSync(path.join(dir, "v2-home-result.json"), JSON.stringify({ checks: passed, note: "Synthetic data only; disposable database." }, null, 2));
    console.log(`FF-V2-B12 Customer Home browser journey PASS (${passed} checks)`);
  } finally {
    if (prior !== undefined) await admin.query("INSERT INTO platform_settings(key,value) VALUES('customer_home_campaigns',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify(prior)]).catch(() => {});
    await browser.close(); await admin.end(); await h.close();
  }
}
withTestDatabase(run).catch((e) => { console.error(e); process.exit(1); });
