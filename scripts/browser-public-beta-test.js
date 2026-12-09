"use strict";
// FINDFIX Public Beta interface: every public page states the deployment's restrictions BEFORE any submit and offers no sign-up or booking
// while sign-up is closed; the release API failing hides sign-up (fail closed); development keeps its sign-up workflow. Real Chromium,
// desktop and phone. Screenshots go to FF_EVIDENCE_DIR (default: a temporary folder). Run: node --env-file=.env scripts/browser-public-beta-test.js
const path = require("node:path");
const ROOT = path.resolve(__dirname, "..");
const { chromium } = require(path.join(ROOT, "node_modules/@playwright/test"));
const { config } = require(path.join(ROOT, "server/config"));
const { database } = require(path.join(ROOT, "server/db"));
const { createApp } = require(path.join(ROOT, "server/app"));
const out = process.env.FF_EVIDENCE_DIR || require("node:fs").mkdtempSync(path.join(require("node:os").tmpdir(), "ff-public-beta-"));
require("node:fs").mkdirSync(out, { recursive: true });
const results = [];
const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${d ? " (" + d + ")" : ""}`); };
(async () => {
  const local = config();
  const db = database(local.databaseUrl);
  const betaPort = local.port + 31, devPort = local.port + 32;
  const beta = createApp(db, { ...local, mode: "staging", port: betaPort, origin: `http://127.0.0.1:${betaPort}`, secureCookies: true, trustProxy: "loopback", noindex: true, syntheticOnly: true, publicBeta: true, betaMaxDbMb: 2048,
    access: { team: "https://x.cloudflareaccess.com", aud: "0".repeat(64), scope: "platform" } }, { accessKeys: async () => null }).listen(betaPort, "127.0.0.1");
  const dev = createApp(db, { ...local, port: devPort, origin: `http://127.0.0.1:${devPort}` }).listen(devPort, "127.0.0.1");
  // FINDFIX-FULL-BETA-001: the same Public Beta with self-service TEST sign-up open.
  const synPort = local.port + 33;
  const syn = createApp(db, { ...local, mode: "staging", port: synPort, origin: `http://127.0.0.1:${synPort}`, secureCookies: true, trustProxy: "loopback", noindex: true, syntheticOnly: true, publicBeta: true, betaSignup: "synthetic", betaMaxDbMb: 2048,
    access: { team: "https://x.cloudflareaccess.com", aud: "0".repeat(64), scope: "platform" } }, { accessKeys: async () => null }).listen(synPort, "127.0.0.1");
  const browser = await chromium.launch();
  try {
    for (const [label, viewport] of [["desktop", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
      const page = await browser.newPage({ viewport });
      const errors = []; page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`http://127.0.0.1:${betaPort}/?login`);
      await page.waitForSelector("[data-signup=closed]", { timeout: 15000 });
      const text = await page.locator("main").innerText();
      // SYS-01 R3: one quiet line instead of a warning box; no Beta badge and no deployment/technical wording on the sign-in screen.
      check(`${label}: "sign-up not open" line visible before any submit (no warning box, no badge)`, await page.locator("[data-signup=closed]").isVisible() && (await page.locator(".au-notice, .au-badge, .mp-closed").count()) === 0);
      check(`${label}: no deployment wording on the sign-in screen`, !/Local Development|Restricted UAT|Public Beta/.test(text));
      check(`${label}: no create-business button`, (await page.getByRole("button", { name: "สร้างกิจการ" }).count()) === 0);
      check(`${label}: no sign-up fields`, (await page.locator("[name=tenant_name], [name=slug]").count()) === 0);
      check(`${label}: login form still available`, (await page.locator("[name=email]").count()) === 1 && (await page.getByRole("button", { name: "เข้าสู่ระบบ" }).count()) >= 1);
      check(`${label}: no page errors`, errors.length === 0, errors.join("; "));
      await page.screenshot({ path: path.join(out, `public-beta-login-${label}.png`), fullPage: true });
      await page.close();
    }
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${devPort}/?login`);
    await page.getByRole("button", { name: "สร้างกิจการ" }).waitFor({ timeout: 15000 });
    await page.getByRole("button", { name: "สร้างกิจการ" }).click();
    check("development: create-business form unchanged", (await page.locator("[name=tenant_name]").count()) === 1);
    check("development: no Local Development wording (R3)", !(await page.locator("main").innerText()).includes("Local Development"));
    await page.close();
    // Fail closed: when the release API cannot be read, the screen never offers sign-up (even on a server where sign-up is open).
    const fc = await browser.newPage();
    await fc.route("**/api/public/release", (r) => r.abort());
    await fc.goto(`http://127.0.0.1:${devPort}/?login`);
    await fc.waitForSelector("[data-signup=closed]", { timeout: 15000 });
    check("release API failure: sign-up hidden (fail closed)", (await fc.getByRole("button", { name: "สร้างกิจการ" }).count()) === 0 && (await fc.locator("[name=tenant_name]").count()) === 0);
    check("release API failure: no Local Development text", !(await fc.locator("main").innerText()).includes("Local Development"));
    await fc.close();
    const fc2 = await browser.newPage();
    await fc2.route("**/api/public/release", (r) => r.fulfill({ status: 500, body: "{}" }));
    await fc2.goto(`http://127.0.0.1:${devPort}/?login`);
    await fc2.waitForSelector("[data-signup=closed]", { timeout: 15000 });
    check("release API 500: sign-up hidden (fail closed)", (await fc2.getByRole("button", { name: "สร้างกิจการ" }).count()) === 0);
    await fc2.close();
    // Every public page in Public Beta, desktop and phone: no visible button or link that offers sign-up or booking; no sign-up fields.
    const CTA = /สมัคร|สร้างกิจการ|สร้างบัญชี|จอง/;
    for (const [label, viewport] of [["desktop", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]])
      // FF-V2-PX-001: every destination the new navigation reaches (tabs ค้นหา/การจอง/บัญชี, header updates and quotation request) is checked too.
      for (const p of ["/", "/portal.html", "/marketplace.html", "/marketplace.html#/account", "/marketplace.html#/search", "/marketplace.html#/mine", "/marketplace.html#/requests", "/marketplace.html#/new", "/marketplace.html#/compare", "/join.html", "/track.html"]) {
        const pg = await browser.newPage({ viewport });
        const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
        await pg.goto(`http://127.0.0.1:${betaPort}${p}`);
        await pg.waitForTimeout(1500);
        // Navigation bars name destinations (e.g. the approved "การจอง" tab = the visitor's own bookings list), not calls to sign up or book;
        // every button and link in the page content is still checked (FF-V2-PX-001).
        const ctas = (await pg.locator("button:visible, a:visible, input[type=submit]:visible").evaluateAll((ns) => ns.filter((n) => !n.closest("nav")).map((n) => n.innerText))).filter((t) => CTA.test(t));
        const fields = await pg.locator("[name=tenant_name], [name=slug], #mp-name, [name=role]").count();
        check(`${label} ${p}: no sign-up/booking call to action`, ctas.length === 0 && fields === 0 && errs.length === 0, JSON.stringify({ ctas, fields, errs }));
        await pg.screenshot({ path: path.join(out, `public-beta-${label}${p.replace(/[/.#]/g, "-")}.png`), fullPage: true });
        await pg.close();
      }
    // FF-PUBLIC-TRUST-001: the registration page of a test-data deployment never requests or shows the provider directory, and the sandbox
    // Marketplace says on every screen that everything in it is test data and not an opening of real services.
    for (const [label, viewport] of [["desktop", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
      const pg = await browser.newPage({ viewport });
      const asked = []; pg.on("request", (r) => { if (r.url().includes("/api/public/providers") || r.url().includes("/api/public/categories")) asked.push(r.url()); });
      await pg.goto(`http://127.0.0.1:${betaPort}/join.html`); await pg.waitForTimeout(1500);
      check(`${label} /join.html: no directory request, section and link hidden, no provider card`, asked.length === 0 && !(await pg.locator("#directory").isVisible()) && !(await pg.locator('a[href="#directory"]').isVisible()) && (await pg.locator("#directory-list .lp-card").count()) === 0, JSON.stringify(asked));
      check(`${label} /join.html: no "verified provider" wording anywhere`, !/ยืนยันแล้วโดยการตรวจสอบจริง/.test(await pg.locator("body").innerText()));
      await pg.goto(`http://127.0.0.1:${betaPort}/marketplace.html`); await pg.waitForTimeout(1500);
      const note = pg.locator("[data-test-environment]");
      check(`${label} /marketplace.html: test-environment notice visible and honest`, (await note.first().isVisible()) && (await note.first().innerText()).includes("ข้อมูลทดสอบ") && (await note.first().innerText()).includes("ไม่ใช่การเปิดรับบริการจริง"));
      await pg.close();
    }
    // Development workflow unchanged on the other public pages.
    for (const [p, want] of [["/portal.html", "สมัครใช้งาน"], ["/marketplace.html#/account", "สมัครใช้งาน"]]) {
      const pg = await browser.newPage();
      await pg.goto(`http://127.0.0.1:${devPort}${p}`);
      await pg.waitForTimeout(1500);
      check(`development ${p}: sign-up still offered`, (await pg.locator("button:visible").allInnerTexts()).some((t) => t.includes(want)));
      await pg.close();
    }
    // Test sign-up mode: sign-up offered on /, portal and marketplace account, always with the "made-up data only" notice; footer says so.
    for (const [label, viewport] of [["desktop", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
      const pg = await browser.newPage({ viewport });
      await pg.goto(`http://127.0.0.1:${synPort}/?login`);
      await pg.getByRole("button", { name: "สร้างกิจการ" }).first().waitFor({ timeout: 15000 });
      check(`test sign-up ${label} /: sign-in screen clean (no warning box), sign-up offered`, (await pg.locator(".au-notice, .au-badge, .mp-closed").count()) === 0 && !/Local Development|Public Beta/.test(await pg.locator("main").innerText()));
      await pg.getByRole("button", { name: "สร้างกิจการ" }).first().click();
      // R3: on the PUBLIC sign-up form, a short line next to the submit button: made-up data only, no real charges.
      const note = pg.locator("form [data-beta=test-data-only]");
      check(`test sign-up ${label} /: sign-up form shows the test-data / no-charge line before submit`, (await pg.locator("[name=tenant_name]").count()) === 1 && (await note.isVisible()) && (await note.innerText()).includes("@example.test") && (await note.innerText()).includes("ไม่มีการเรียกเก็บเงินจริง"));
      await pg.screenshot({ path: path.join(out, `beta-test-signup-${label}.png`), fullPage: true });
      await pg.close();
      for (const p of ["/portal.html", "/marketplace.html#/account"]) {
        const q = await browser.newPage({ viewport });
        await q.goto(`http://127.0.0.1:${synPort}${p}`);
        await q.waitForSelector("[data-beta=test-data-only]", { timeout: 15000 });
        check(`test sign-up ${label} ${p}: notice and sign-up offered`, (await q.locator("button:visible").allInnerTexts()).some((x) => x.includes("สมัครใช้งาน")));
        await q.close();
      }
    }
    const mp = await browser.newPage();
    await mp.goto(`http://127.0.0.1:${betaPort}/marketplace.html`);
    await mp.waitForSelector("[data-marketplace=closed]", { timeout: 15000 });
    check("marketplace closed notice no longer suggests booking works", !(await mp.locator("main, body").first().innerText()).includes("จองบริการกับร้านที่คุณเป็นลูกค้าอยู่ได้ตามปกติ"));
    await mp.close();
    // SYS-03: the registration page works end to end in the synthetic Public Beta: synthetic OTP channel (nothing is sent, @example.test only), no real contact accepted.
    {
      const { Client } = require("pg");
      const owner = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL }); await owner.connect();
      const prior = (await owner.query("SELECT value FROM platform_settings WHERE key='waitlist_collection_active'")).rows[0].value;
      try {
        await owner.query("DELETE FROM auth_limits");
        for (const [purpose, body] of [["WAITLIST_PROCESSING", "ประกาศสังเคราะห์สำหรับการทดสอบ ห้ามกรอกข้อมูลจริง"], ["WAITLIST_MARKETING", "ขอความยินยอมสังเคราะห์"]]) {
          const id = (await owner.query("INSERT INTO privacy_notices(purpose,version,body,created_by) SELECT $1,COALESCE(max(version),0)+1,$2,gen_random_uuid() FROM privacy_notices WHERE purpose=$1 RETURNING id", [purpose, body])).rows[0].id;
          await owner.query("UPDATE privacy_notices SET status='RETIRED' WHERE purpose=$1 AND status='ACTIVE'", [purpose]);
          await owner.query("UPDATE privacy_notices SET status='ACTIVE',activated_by=gen_random_uuid(),activated_at=now() WHERE id=$1", [id]);
        }
        await owner.query("UPDATE platform_settings SET value='true' WHERE key='waitlist_collection_active'");
        for (const [label, viewport] of [["desktop", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
          const pg = await browser.newPage({ viewport }); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
          const sent = []; pg.on("request", (r) => { if (r.method() === "POST" && r.url().includes("/api/public/waitlist")) sent.push(r.url()); });
          await pg.goto(`http://127.0.0.1:${betaPort}/n0-register.html?utm_source=beta&type=${label === "desktop" ? "business" : "customer"}`); // preserved pre-registration page (FF-V5-01 moved it off /join.html)
          await pg.waitForFunction(() => document.querySelector("#lp-status").dataset.state === "open");
          check(`${label} beta registration: banner says test environment and example.test only`, /สภาพแวดล้อมทดสอบ/.test(await pg.locator("#lp-status").innerText()) && /example\.test/.test(await pg.locator("#lp-status").innerText()));
          await pg.fill("#f-name", "ร้านสังเคราะห์ " + label);
          await pg.fill("#f-contact", "someone@gmail.com"); await pg.check("#f-consent"); await pg.click("#join-submit");
          check(`${label} beta registration: a real-looking address is refused in the page, nothing sent`, /@example\.test/.test(await pg.locator("#e-contact").innerText()) && sent.length === 0);
          const email = `${label}-${Date.now().toString(36)}@example.test`;
          await pg.fill("#f-contact", email); await pg.selectOption("#f-province", "10"); await pg.click("#join-submit");
          await Promise.race([pg.locator("#inbox-helper").waitFor({ state: "visible" }), pg.locator("#join-error").waitFor({ state: "visible" })]);
          if (await pg.locator("#join-error").isVisible()) throw new Error("registration refused: " + (await pg.locator("#join-error").innerText()));
          const hint = await pg.locator("#inbox-code-text").innerText();
          check(`${label} beta registration: the synthetic code is shown to the requester only (no e-mail sent)`, /[0-9]{6}/.test(hint) && /ไม่มีการส่งอีเมลจริง/.test(hint));
          await pg.click("#inbox-fill"); await pg.click("#join-submit");
          await pg.locator("#join-done").waitFor({ state: "visible" });
          const row = (await owner.query("SELECT kind,province,source FROM waitlist_entries WHERE contact_value=$1", [email])).rows[0];
          check(`${label} beta registration: stored with kind, Bangkok and attribution`, row && row.kind === (label === "desktop" ? "BUSINESS" : "CONSUMER") && row.province === "กรุงเทพมหานคร" && row.source.utm_source === "beta");
          const other = await (await fetch(`http://127.0.0.1:${betaPort}/api/public/beta/otp-inbox?to=${encodeURIComponent("nobody@gmail.com")}`)).json();
          check(`${label} beta registration: the inbox never answers for a real-looking address`, other.latest === null);
          check(`${label} beta registration: no page errors`, errs.length === 0, errs.join("; "));
          await pg.screenshot({ path: path.join(out, `beta-registration-${label}.png`), fullPage: true });
          await pg.close();
        }
        const noInbox = await fetch(`http://127.0.0.1:${devPort}/api/public/beta/otp-inbox?to=a@example.test`);
        check("development (not synthetic-only) deployment has no synthetic inbox route", noInbox.status === 404);
      } finally {
        await owner.query("UPDATE platform_settings SET value=$1::jsonb WHERE key='waitlist_collection_active'", [JSON.stringify(prior)]); await owner.end();
      }
    }
    // FF-V5-01: /join.html is the shop and partner sign-up page. With sign-up open (synthetic Beta) both paths reach the REAL sign-up forms;
    // with sign-up closed the page offers no sign-up action at all (checked above with the other public pages).
    for (const [label, viewport] of [["desktop", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
      const pg = await browser.newPage({ viewport }); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.goto(`http://127.0.0.1:${synPort}/join.html`);
      await pg.waitForFunction(() => document.querySelector("#pj-status").dataset.state);
      check(`${label} /join.html (sign-up open): test-data notice before any sign-up`, (await pg.locator("#pj-status").getAttribute("data-state")) === "test" && /example\.test/.test(await pg.locator("#pj-status").innerText()));
      const hrefs = await pg.locator(".pj-cta").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
      check(`${label} /join.html: shop and partner sign-up lead to the real forms`, JSON.stringify(hrefs) === JSON.stringify(["/?signup=business", "/portal.html?signup=provider"]), JSON.stringify(hrefs));
      check(`${label} /join.html: no waiting-list form`, (await pg.locator("#join-form, [name=consent_processing], [name=contact]").count()) === 0);
      await pg.screenshot({ path: path.join(out, `join-shops-partners-${label}.png`), fullPage: true });
      await pg.locator('.pj-cta[data-cta="shop"]').click();
      await pg.locator("[name=tenant_name]").waitFor({ timeout: 15000 });
      check(`${label} shop sign-up: business registration form (name, e-mail, password, business name)`, (await pg.locator("[name=tenant_name]").count()) === 1);
      if (label === "desktop") { // a brand-new business (no services yet) lands on its setup guide, with no stray "null" text
        const sfx = Date.now().toString(36);
        await pg.locator("form [name=name]").fill("เจ้าของร้านทดสอบ"); await pg.locator("form [name=tenant_name]").fill("ร้านทดสอบ " + sfx);
        await pg.locator("form [name=email]").fill(`v5-shop-${sfx}@example.test`); await pg.locator("form [name=password]").fill("Synthetic-password-" + sfx);
        await pg.getByRole("button", { name: "สร้างกิจการ" }).last().click();
        await pg.locator(".setup-wizard .setup-next").waitFor({ timeout: 20000 });
        const guide = await pg.locator(".setup-wizard").innerText();
        check("new shop from the sign-up page: account created, setup guide shows the next step and no stray text", guide.includes("ขั้นต่อไป · 1/6") && !/\bnull\b|undefined/.test(guide), guide.slice(0, 160).replace(/\s+/g, " "));
        await pg.context().clearCookies();
      }
      await pg.goto(`http://127.0.0.1:${synPort}/join.html`);
      await pg.locator('.pj-cta[data-cta="partner"]').click();
      await pg.locator("select[name=role]").waitFor({ timeout: 15000 });
      check(`${label} partner sign-up: network registration with the partner role preselected`, (await pg.locator("select[name=role]").inputValue()) === "provider");
      await pg.goto(`http://127.0.0.1:${synPort}/?login`); await pg.locator(".au-public").waitFor();
      check(`${label} sign-in screen: Marketplace without sign-in and the shop/partner page are linked`, (await pg.locator('.au-public a[href="/marketplace.html"]').count()) === 1 && (await pg.locator('.au-public a[href="/join.html"]').count()) === 1);
      check(`${label} /join.html: no page errors`, errs.length === 0, errs.join("; "));
      await pg.close();
    }
  } finally {
    await browser.close(); beta.close(); dev.close(); syn.close(); await db.pool.end();
  }
  console.log(`SUMMARY ${results.filter(Boolean).length}/${results.length} PASS (screenshots: ${out})`);
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch((e) => { console.error("BROWSER CHECK ERROR:", e.message); process.exit(2); });
