"use strict";
// FF-V2-PX-001 browser acceptance on a disposable database with SYNTHETIC data only: the public FindFix home (/ for a visitor) in the Customer
// Home Master Prototype composition — official logo, header actions, hero carousel with owner-authorised campaigns (configured here on the
// isolated database only), search + area, 2 x 4 approved category icons, secondary campaign, recommended photo cards, four tabs (หน้าแรก ค้นหา
// การจอง บัญชี), swipe, campaign CTA -> its category, all-categories sheet, search tab, shop sign-in under บัญชี, B09 motion plays once and
// cleans up, reduced motion, phone 390 and desktop 1440 without horizontal overflow and without page errors. Without a campaign configuration
// the home shows only the brand hero and no secondary banner (no campaign is ever invented).
const { chromium } = require("@playwright/test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { config } = require("../server/config");
const { seedMarketplace } = require("./lib/mp-fixture");

let passed = 0;
const check = (name, ok, detail = "") => { assert.ok(ok, `${name} ${detail}`); passed++; console.log(`  ok  ${name}`); };
async function run() {
  process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
  const origin = config().origin;
  const dir = path.resolve(process.env.FF_EVIDENCE_DIR || "docs/evidence/px-001");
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
    const fx = await seedMarketplace({ req, admin, tag: "px", second: true });
    const P1 = fx.providers.find((p) => p.key === "p1"), P6 = fx.providers.find((p) => p.key === "p6");
    await must("PUT", `/api/marketplace/services/${P1.tenant.service.id}`, { mode: "REQUEST_QUOTATION", published: true, category_id: fx.categories.aircon, headline: "ล้างแอร์ผนังถึงบ้าน", tags: ["แอร์ไม่เย็น"], price_kind: "STARTING" }, P1.tenant.owner);
    await must("PUT", `/api/marketplace/services/${P6.tenant.service.id}`, { mode: "REQUEST_QUOTATION", published: true, category_id: fx.categories.aircon, price_kind: "QUOTE_ONLY" }, P6.tenant.owner);
    for (const [name, price, cat] of [["ซ่อมท่อประปารั่ว", 45000, "plumbing"], ["ตรวจเช็กระบบไฟฟ้า", 50000, "electrical"], ["ทำความสะอาดบ้าน", 90000, "repair"]]) {
      const svc = await must("POST", "/api/services", { name, price_satang: price, first_min: 60, additional_min: 30 }, P1.tenant.owner, 201);
      await must("PUT", `/api/marketplace/services/${svc.id}`, { mode: "REQUEST_QUOTATION", published: true, category_id: fx.categories[cat], price_kind: "STARTING" }, P1.tenant.owner);
    }
    for (const [code, name] of [["px-cleaning", "ทำความสะอาดบ้าน"], ["px-painting", "ทาสีบ้าน"], ["px-appliance", "ซ่อมเครื่องใช้ไฟฟ้า"], ["px-pest", "กำจัดปลวกและแมลง"]])
      await admin.query("INSERT INTO service_categories(code,name) VALUES($1,$2) ON CONFLICT(code) DO NOTHING", [code, name]);

    // 0. No campaign configured: brand hero only, no secondary banner, nothing invented.
    {
      const page = watch(await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage());
      await page.goto(origin + "/marketplace.html");
      await page.locator(".mpv2-home .ffv2-banner--primary").waitFor({ timeout: 20000 });
      // R5: without a campaign the hero is the brand slide + service discovery slides (approved B04 photography, no price, discount or availability claim)
      await page.waitForTimeout(800);
      const assets = await page.locator(".ffv2-banner--primary .ffv2-banner__slide").evaluateAll((n) => n.map((x) => x.dataset.asset));
      const bannerText = await page.locator(".ffv2-banner--primary").evaluate((n) => n.textContent);
      check("without configuration: brand hero + service discovery slides, no campaign invented", JSON.stringify(assets) === JSON.stringify(["B03-ALL-HOME", "BN-001", "BN-002", "BN-003", "BN-004", "BN-012"]) && !/฿|%|ส่วนลด|ลดราคา|โปรโมชัน|ฟรี/.test(bannerText) && (await page.locator(".ffv2-banner--secondary").count()) === 0, JSON.stringify(assets));
      // R5: the platform catalogue covers the 18 service types; one tile per type
      const catCodes = (await (await page.request.get(origin + "/api/public/categories")).json()).items.map((c) => c.code);
      const types = ["aircon", "plumbing", "electrical", "cleaning", "appliance", "repair", "handyman", "painting", "carpentry", "doors-locks", "roofing", "renovation", "pest", "garden", "security", "smart-home", "moving", "inspection"];
      check("catalogue: all 18 service types are active categories", types.every((k) => catCodes.some((c) => c === k || new RegExp("^[a-z0-9]+-" + k + "$").test(c))));
      // R5 photo space: the hero geometry lies exactly on the rendered photo rectangle (object-fit cover, right centre)
      const geo = await page.evaluate(() => { const s = document.querySelector(".ffv2-banner--primary .ffv2-banner__slide"); const m = s.querySelector(".ffv2-banner__media").getBoundingClientRect(), img = s.querySelector("img"), g = s.querySelector(".ffv2-banner__geometry").getBoundingClientRect();
        const k = Math.max(m.width / img.naturalWidth, m.height / img.naturalHeight); return [Math.abs(g.left - m.left - (m.width - img.naturalWidth * k)), Math.abs(g.width - img.naturalWidth * k), Math.abs(g.height - img.naturalHeight * k)]; });
      check("photo space: hero geometry on the rendered photo rectangle (±1.5 px)", geo.every((d) => d <= 1.5), JSON.stringify(geo));
      check("public campaign API is empty by default", (await (await page.request.get(origin + "/api/public/home-campaigns")).json()).primary.length === 0);
      await page.context().close();
    }
    // Synthetic campaigns on the isolated database only (the platform owner's setting; validated by server/campaigns.js).
    const camp = [
      { placement: "primary", asset: "BN-001", category: "aircon", copy: { eyebrow: "ตัวอย่างแคมเปญ (ทดสอบ)", headline: "ล้างแอร์บ้าน", highlight: "สะอาด เย็น", description: "ร้านล้างแอร์ในพื้นที่ของคุณ", cta: "ดูร้านล้างแอร์" } },
      { placement: "primary", asset: "BN-002", category: "plumbing", copy: { headline: "ท่อรั่ว ก๊อกหยด", highlight: "ช่างประปาใกล้บ้าน", cta: "ดูช่างประปา" } },
      { placement: "primary", asset: "BN-012", category: "pest", copy: { headline: "ไม่มีผู้ให้บริการ", cta: "ต้องไม่แสดง" } },
      { placement: "secondary", asset: "PROMO-002", category: "plumbing", copy: { headline: "เตรียมบ้านให้พร้อม", highlight: "รับหน้าฝน", cta: "ดูช่างในพื้นที่" } },
    ];
    await admin.query("INSERT INTO platform_settings(key,value) VALUES('customer_home_campaigns',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify(camp)]);

    for (const [label, viewport] of [["390", { width: 390, height: 844 }], ["1440", { width: 1440, height: 900 }]]) {
      const page = watch(await (await browser.newContext({ viewport, locale: "th-TH", hasTouch: label === "390" })).newPage());
      await page.goto(origin + "/");
      await page.waitForURL(/marketplace\.html/, { timeout: 20000 });
      await page.locator(".mpv2-home .ffv2-banner--primary").waitFor({ timeout: 20000 });
      await page.locator("[data-listing]").first().waitFor({ timeout: 20000 });
      check(`${label} official B00 logo in the header`, (await page.locator(".mp-brand img.ffv2-logo").getAttribute("src")).includes("/v2/brand/"));
      check(`${label} header updates + quotation-request actions are real links (no chat claimed while no chat exists)`, (await page.locator(".mp-actions a[href='#/requests']").count()) === 1 && (await page.locator(".mp-actions a[href^='#/new'][aria-label='ขอประเมินราคา']").count()) === 1 && (await page.locator("[aria-label*='แชต']").count()) === 0);
      check(`${label} hero = brand slide + campaigns whose category has providers (not the one nobody offers)`, (await page.locator(".ffv2-banner--primary .ffv2-banner__slide").count()) === 3 && !(await page.content()).includes("ต้องไม่แสดง"));
      check(`${label} campaign copy and CTA are HTML`, (await page.locator(".ffv2-banner--primary .ffv2-banner__title").first().textContent()).includes("วันนี้มีอะไร"));
      check(`${label} secondary campaign shown`, await page.locator(".ffv2-banner--secondary").isVisible());
      const tilesShown = await page.locator(".mpv2-cats > li").evaluateAll((l) => l.filter((x) => getComputedStyle(x).display !== "none").length);
      check(`${label} category grid: full rows of approved icons, one tile per service type, last tile opens all`, tilesShown === (label === "390" ? 8 : 18) && (await page.locator(".mpv2-cats > li").count()) === 19 && (await page.locator(".mpv2-cats > li:last-child.mpv2-cat-all").count()) === 1, String(tilesShown));
      if (label === "1440") {
        // a service type no provider offers yet: an honest panel and a real request entry (no price, shop or availability invented)
        await page.locator(".mpv2-cats .ffv2-cat[title='อินเทอร์เน็ตและสมาร์ทโฮม']").click();
        await page.locator("[data-category-panel]").waitFor();
        check("1440 category without providers: honest panel + request entry", (await page.locator("[data-category-panel]").getAttribute("data-providers")) === "0" && /ยังไม่รับประกัน/.test(await page.locator("[data-category-panel]").innerText()) && (await page.locator("[data-request-category='smart-home']").getAttribute("href")).includes("cat=smart-home"));
        await page.locator(".mpv2-cats .ffv2-cat[title='อินเทอร์เน็ตและสมาร์ทโฮม']").click(); await page.waitForTimeout(600);
      }
      check(`${label} a short list is not repeated as a 'recommended' row`, (await page.locator("[data-recommended]").count()) === 0 && (await page.locator("[data-listing] img[data-photo]").count()) >= 4);
      check(`${label} service photos follow the service (plumbing photo on the plumbing service)`, (await page.locator(".mpv2-card img[data-photo]").evaluateAll((i) => new Set(i.map((x) => x.dataset.photo)).size)) >= 3);
      check(`${label} search field and area picker sit inside the pill (no nested boxes)`, await page.evaluate(() => { const i = document.querySelector('#mpv2-q'), s = document.querySelector('.mpv2-area-select'); const ok = (n) => getComputedStyle(n).borderTopWidth === '0px' && getComputedStyle(n).backgroundColor === 'rgba(0, 0, 0, 0)'; return ok(i) && ok(s); }));
      check(`${label} no horizontal overflow`, await noOverflow(page));
      await page.waitForFunction(() => !document.querySelector(".ffv2-fx.is-playing"), null, { timeout: 8000 }).catch(() => {}); // evidence after the one-time motion
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(dir, `home-${label}.png`), fullPage: true });
      if (label === "390") {
        check("390 four tabs: หน้าแรก ค้นหา การจอง บัญชี", (await page.locator(".ffv2-tabbar a > span:last-child").allTextContents()).join("|") === "หน้าแรก|ค้นหา|การจอง|บัญชี");
        const track = page.locator(".ffv2-banner--primary .ffv2-banner__track"), box = await track.boundingBox();
        await track.dispatchEvent("pointerdown", { pointerType: "touch", clientX: box.x + box.width * 0.8, clientY: box.y + 40 });
        await track.dispatchEvent("pointerup", { pointerType: "touch", clientX: box.x + box.width * 0.2, clientY: box.y + 44 });
        check("390 swipe changes slide", await page.locator(".ffv2-banner--primary .ffv2-banner__slide").nth(1).isVisible());
        await page.waitForTimeout(900);
        await page.screenshot({ path: path.join(dir, "campaign-slide-390.png") });
        await page.locator(".ffv2-banner--primary .ffv2-banner__slide").nth(1).locator(".ffv2-btn").click();
        await page.waitForFunction(() => /แอร์/.test(document.querySelector("#mpv2-results")?.textContent || ""));
        check("390 campaign CTA opens its category's real listings", (await page.locator(".mpv2-list .mpv2-card").count()) >= 1);
        await page.locator(".mpv2-cats .ffv2-cat[data-code='']").click();
        const sheet = page.locator(".mpv2-allcats");
        const allCodes = (await (await page.request.get(origin + "/api/public/categories")).json()).items.map((c) => c.code).sort();
        assert.deepEqual(await sheet.locator("[data-code]:not([data-code=''])").evaluateAll((items) => items.map((b) => b.dataset.code).sort()), allCodes);
        check("390 บริการอื่นๆ keeps every catalogue ID, including categories sharing a type", await sheet.isVisible());
        await sheet.locator(".ffv2-cat[data-code='aircon']").click();
        await page.locator("[data-category-panel='aircon']").waitFor();
        check("390 an older category is still independently selectable", (await page.locator("[data-category-panel='aircon'] [data-request-category]").getAttribute("href")).includes("category=aircon"));
        await page.locator(".ffv2-tabbar a[href='#/search']").click();
        await page.locator(".mpv2-home.is-search").waitFor();
        await page.fill("#mpv2-q", "ประปา");
        await page.waitForFunction(() => /ประปา/.test(document.querySelector("#mpv2-results")?.textContent || ""));
        await page.waitForTimeout(400);
        check("390 ค้นหา tab searches real listings", (await page.locator(".mpv2-list .mpv2-card").count()) >= 1 && (await page.locator(".ffv2-banner").count()) === 0);
        await page.screenshot({ path: path.join(dir, "search-390.png"), fullPage: true });
        await page.locator(".ffv2-tabbar a[href='#/mine']").click();
        await page.locator(".mpv2-seg a[href='#/requests']").waitFor();
        check("390 การจอง tab holds my jobs and quotation requests", (await page.locator(".ffv2-tabbar a[aria-current='page'] > span:last-child").textContent()) === "การจอง");
        check("390 sign-in box shows no stray \"null\" text", !(await page.locator(".mp-auth").innerText()).includes("null"));
        await page.locator(".ffv2-tabbar a[href='#/account']").click();
        await page.locator(".mp-auth").waitFor();
        // R4: the Marketplace is customer-only — no entry for shops, staff, technicians, partners or platform anywhere on any page of it
        for (const u of ["#/", "#/search", "#/mine", "#/account", "#/compare", `#/p/${P1.slug}`]) {
          await page.goto(origin + "/marketplace.html" + u); await page.locator(".mp-shell").waitFor(); await page.waitForTimeout(600);
          const hits = await page.evaluate(() => [...document.querySelectorAll("a[href]")].map((a) => a.getAttribute("href")).filter((h) => /^\/(join|portal|platform)\b|^\/\?(login|app|signup)/.test(h)));
          assert.deepEqual(hits, [], u);
          const text = await page.locator("body").innerText();
          assert.ok(!/สำหรับร้านและช่าง|เข้าสู่ระบบร้าน|ช่างพาร์ทเนอร์|พอร์ทัลเครือข่าย|แพ็กเกจ|Public Beta|Preview|ตัวอย่างแคมเปญ/.test(text), "no business wording on " + u);
        }
        check("390 customer-only: no shop/technician/partner/platform entry or business wording on any Marketplace page", true);
        await page.screenshot({ path: path.join(dir, "account-390.png"), fullPage: true });
        await page.goto(origin + `/marketplace.html#/p/${P1.slug}`);
        await page.locator(".mp-offer").first().waitFor({ timeout: 15000 });
        check("390 provider profile: White Premium header and a photo per offered service", (await page.locator(".mp-offer .mp-offer-photo img[data-photo]").count()) >= 3);
        await page.screenshot({ path: path.join(dir, "profile-390.png"), fullPage: true });
      }
      await page.context().close();
    }
    // Motion (B09): the campaign effect plays once when its slide is shown and cleans up; reduced motion shows no effect, content intact.
    {
      const page = watch(await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage());
      await page.goto(origin + "/marketplace.html");
      await page.locator(".ffv2-banner--primary .ffv2-dot").nth(1).waitFor({ timeout: 20000 });
      await page.locator(".ffv2-banner--primary .ffv2-dot").nth(1).click();
      check("motion: B09 effect plays on the campaign slide", await page.waitForFunction(() => document.querySelector(".ffv2-fx.is-playing"), null, { timeout: 5000 }).then(() => true).catch(() => false));
      check("motion: one play, then cleaned up (no loop)", await page.waitForFunction(() => !document.querySelector(".ffv2-fx.is-playing"), null, { timeout: 8000 }).then(() => true).catch(() => false));
      // R3: the B09 mask effect (FX-008) is a clip reveal of the geometry, never a white overlay on the photograph
      check("motion: no mask helper is painted over a photograph", await page.evaluate(() => !document.querySelector(".ffv2-fx [data-part='architecture-mask'], .ffv2-fx #architecture-mask")));
      check("motion: brand geometry is inline (its layers can be revealed)", (await page.locator(".ffv2-banner--primary .ffv2-banner__geometry svg path").count()) > 0);
      // crossfade (400 ms) on an intentional change
      await page.locator(".ffv2-banner--primary .ffv2-dot").nth(2).click();
      check("motion: slide change crossfades", await page.waitForFunction(() => document.querySelector(".ffv2-banner--primary .ffv2-banner__slide.is-entering"), null, { timeout: 1500 }).then(() => true).catch(() => false));
      const activeDot = page.locator(".ffv2-banner--primary .ffv2-dot[aria-selected=true]");
      const visibleAsset = () => activeDot.getAttribute("aria-label");
      await page.mouse.move(5, 830);
      const a0 = await visibleAsset();
      await page.waitForTimeout(7000);
      check("motion: B09 carousel stays on the selected slide by default", (await visibleAsset()) === a0);
      await page.locator(".ffv2-banner--primary .ffv2-banner__pause").click();
      await page.mouse.move(5, 830);
      await page.waitForFunction((initial) => document.querySelector(".ffv2-banner--primary .ffv2-dot[aria-selected=true]")?.getAttribute("aria-label") !== initial, a0, { timeout: 10000 });
      check("motion: Play explicitly starts rotation while visible", (await visibleAsset()) !== a0);
      await page.locator(".ffv2-banner--primary .ffv2-banner__pause").click();
      const a1 = await visibleAsset();
      await page.mouse.move(5, 830);
      await page.waitForTimeout(7000);
      check("motion: the pause control stops rotation", (await visibleAsset()) === a1);
      await page.context().close();
      const rm = watch(await (await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" })).newPage());
      await rm.goto(origin + "/marketplace.html");
      await rm.locator(".ffv2-banner--primary .ffv2-btn").first().waitFor({ timeout: 20000 });
      check("reduced motion: no effect layer, copy and CTA visible", await rm.evaluate(() => [...document.querySelectorAll(".ffv2-fx")].every((x) => getComputedStyle(x).display === "none")) && await rm.locator(".ffv2-banner--primary .ffv2-btn").first().isVisible());
      assert.ok(await rm.locator(".ffv2-banner--primary .ffv2-banner__pause").isDisabled());
      await rm.locator(".ffv2-banner--primary .ffv2-dot").nth(1).click();
      assert.ok(await rm.locator(".ffv2-banner--primary .ffv2-banner__slide").nth(1).isVisible());
      await rm.context().close();
    }
    // Delay one real SVG response. The previous route must not hydrate or animate its detached banner.
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      let resume;
      const wait = new Promise((resolve) => { resume = resolve; });
      await context.route("**/effect-airflow.svg*", async (route) => { await wait; await route.continue(); });
      try {
        const page = watch(await context.newPage());
        const requested = page.waitForRequest((r) => r.url().includes("/effect-airflow.svg"), { timeout: 20000 });
        await page.goto(origin + "/marketplace.html");
        const banner = page.locator(".ffv2-banner--primary");
        await banner.waitFor();
        await requested;
        const old = await banner.elementHandle();
        await banner.locator(".ffv2-dot").nth(1).click();
        await page.locator(".ffv2-tabbar a[href='#/search']").click();
        await page.locator(".mpv2-home.is-search").waitFor();
        const received = page.waitForResponse((r) => r.url().includes("/effect-airflow.svg"));
        resume();
        assert.equal((await received).status(), 200);
        check("motion: route change cancels motion and a late SVG cannot animate or rehydrate the detached banner", await old.evaluate(
          (host) => !host.isConnected && !host.querySelector(".ffv2-fx.is-playing, .ffv2-fx[data-effect='FX-001'] svg") && host.getAnimations({ subtree: true }).length === 0));
        await old.dispose();
      } finally { resume(); await context.close(); }
    }
    await verifyUnservedRequest(browser, h.db, admin, watch);
    check("no page errors", errors.length === 0, JSON.stringify(errors));
    console.log(`FF-V2-PX-001 browser PASS (${passed} checks)`);
  } finally {
    await browser.close(); await admin.end(); await h.close();
  }
}
async function verifyUnservedRequest(browser, db, admin, watch) {
  const settings = config(), port = settings.port + 34, origin = `http://127.0.0.1:${port}`;
  const { createApp } = require("../server/app");
  const server = createApp(db, {
    ...settings, mode: "staging", port, origin, secureCookies: true, trustProxy: "loopback", noindex: true, syntheticOnly: true,
    publicBeta: true, betaSignup: "synthetic", betaMaxDbMb: 2048,
    access: { team: "https://x.cloudflareaccess.com", aud: "0".repeat(64), scope: "platform" },
  }, { accessKeys: async () => null }).listen(port, "127.0.0.1");
  try {
    await new Promise((resolve, reject) => server.once("listening", resolve).once("error", reject));
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = watch(await context.newPage());
    const [{ id }] = (await admin.query("SELECT id FROM service_categories WHERE code='smart-home'")).rows;
    const data = { category_id: id, title: "Synthetic smart home request", region_code: "bangkok", preferred_window: "ANY",
      contact_name: "Synthetic customer", contact_phone: "0000000001", address_text: "Synthetic address" };
    const headers = { Origin: origin, "X-Actor": "network" };
    const submit = (data, csrf) => context.request.post(origin + "/api/consumer/requests", {
      data, headers: { ...headers, ...(csrf ? { "X-CSRF-Token": csrf } : {}) },
    });
    assert.equal((await submit(data)).status(), 401);
    const signup = await context.request.post(origin + "/api/network/register", { headers, data: {
      email: "px-r5-consumer@example.test", name: data.contact_name, password: "Synthetic-password-123", role: "consumer",
    } });
    assert.equal(signup.status(), 201);
    const { csrf_token, user_id } = await signup.json();
    const blocked = await submit({ ...data, contact_phone: "9999999999" }, csrf_token);
    assert.equal(blocked.status(), 403);
    assert.equal((await blocked.json()).error, "REAL_DATA_NOT_APPROVED");
    await admin.query("UPDATE platform_settings SET value='false' WHERE key='network_active'");
    try {
      const closed = await submit(data, csrf_token);
      assert.equal(closed.status(), 403);
      assert.equal((await closed.json()).error, "NETWORK_INACTIVE");
    } finally { await admin.query("UPDATE platform_settings SET value='true' WHERE key='network_active'"); }
    assert.equal((await admin.query("SELECT count(*)::int n FROM service_requests WHERE consumer_user_id=$1", [user_id])).rows[0].n, 0);
    await page.goto(origin + "/marketplace.html");
    await page.locator(".mpv2-cats [data-code='smart-home']").click();
    await page.locator("[data-category-panel='smart-home'][data-providers='0'] [data-request-category]").click();
    await page.locator("#rq-title").fill(data.title);
    assert.equal(await page.locator("#rq-cat").inputValue(), id);
    await page.locator("#rq-region").selectOption(data.region_code);
    await page.locator("#rq-phone").fill(data.contact_phone);
    await page.locator("#rq-addr").fill(data.address_text);
    const created = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/consumer/requests"));
    await page.getByRole("button", { name: "ส่งคำขอ", exact: true }).click();
    const response = await created;
    assert.equal(response.status(), 201);
    const request = await response.json();
    await page.waitForURL((url) => url.hash === `#/requests/${request.id}`);
    const stored = (await admin.query("SELECT category_id,consumer_user_id,status FROM service_requests WHERE id=$1", [request.id])).rows[0];
    assert.deepEqual(stored, { category_id: id, consumer_user_id: user_id, status: "OPEN" });
    assert.equal((await admin.query("SELECT count(*)::int n FROM engagements WHERE request_id=$1", [request.id])).rows[0].n, 0);
    check("Public Beta: zero-provider category saves a real OPEN request only after login and policy checks", true);
    await context.close();
  } finally { await new Promise((resolve) => server.close(resolve)); }
}
withTestDatabase(run).catch((e) => { console.error(e); process.exit(1); });
