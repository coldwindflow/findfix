"use strict";
// M07 browser journeys on a real PostgreSQL test database with SYNTHETIC data: N0 release-candidate landing page driven by KEYBOARD ONLY, the activation kill switch, moderated portfolio images end to end
// (real PNG upload, moderation preview, public display), profile completeness, offline behaviour (no false success), service-worker shell, logout cache clearing, dialog focus/Escape/confirmation behaviour.
// Contrast + structural audits run on every page. Automated checks only: manual screen-reader and real-device testing are NOT performed here.
const { chromium } = require("@playwright/test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const { Client } = require("pg");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { config } = require("../server/config");
const { auditPage } = require("./lib/browser-audit");

const PASSWORD = "Synthetic-password-123";
// A genuine, renderable 48x48 PNG (so the browser can decode it), built without any dependency.
function realPng() {
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0); return Buffer.concat([len, td, crc]); };
  const w = 48, ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(w, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * w); for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = 0; raw[o + 1] = 91 + (x % 8) * 8; raw[o + 2] = 197; }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
async function run() {
  process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
  const origin = config().origin;
  const dir = path.resolve(process.env.FF_EVIDENCE_DIR || "docs/evidence/m07");
  fs.mkdirSync(dir, { recursive: true });
  const failures = path.resolve(process.env.FF_FAILURE_DIR || ".local/browser-failures");
  fs.mkdirSync(failures, { recursive: true });
  const h = await harness();
  const mailbox = require("../test/support/waitlist-mailbox")();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const browser = await chromium.launch({ headless: true });
  const errors = [], pages = [], audit = [];
  const must = async (m, p, b, s, st, extra = {}) => { const r = await h.request(m, p, b, s, { "Idempotency-Key": crypto.randomUUID(), ...extra }); assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(r.data)}`); return r.data; };
  const open = async (cookies, viewport, name, url = "/?login") => {
    const ctx = await browser.newContext({ viewport, locale: "th-TH", timezoneId: "Asia/Bangkok", acceptDownloads: true });
    if (cookies.length) await ctx.addCookies(cookies.map(([n, v]) => ({ name: n, value: v, url: origin, httpOnly: true, sameSite: "Strict" })));
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
    page.on("console", (m) => m.type() === "error" && !/status of (40[0-4]|409|410|429|503)|ERR_INTERNET_DISCONNECTED|Failed to load resource: net::/.test(m.text()) && errors.push(`${name}: ${m.text()}`));
    pages.push(page);
    await page.goto(origin + url);
    return page;
  };
  const dlg = (page, name) => page.getByRole("dialog").filter({ has: page.getByRole("heading", { name }) });
  const nav = async (page, label) => { await page.getByRole("navigation", { name: "เมนูหลัก" }).getByRole("button", { name: label, exact: true }).click(); await page.locator("#main h1").first().waitFor(); await page.waitForLoadState("networkidle"); };
  const noOverflow = async (page, label) => { const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })); assert.ok(o.sw <= o.cw + 1, `${label}: horizontal overflow`); };
  const shot = (page, name) => page.screenshot({ path: path.join(dir, name), fullPage: true });
  const a11y = async (page, label) => { const r = await auditPage(page); audit.push({ page: label, issues: r.out.length, contrast_checked: r.checked, contrast_skipped: r.skipped }); assert.deepEqual(r.out, [], `${label}: accessibility issues`); };
  const tab = async (page, label) => { await page.locator("[data-tab]").filter({ hasText: label }).first().click(); await page.waitForTimeout(250); await page.waitForLoadState("networkidle"); };
  const toastText = (page, text) => page.locator("#toast").getByText(text).first().waitFor();
  let step = "setup";
  try {
    await admin.query("DELETE FROM auth_limits");
    await admin.query("UPDATE platform_settings SET value='false' WHERE key IN ('waitlist_collection_active','founding_applications_open','public_directory_active','policy_governance_active','real_billing_enabled')");
    const mkAdmin = async (suffix, ...scopes) => { const u = await h.register(suffix); await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [u.user_id]); await admin.query("INSERT INTO platform_admin_scopes(user_id,scope) SELECT $1,x FROM unnest($2::text[]) x", [u.user_id, scopes]); return u; };
    const ED = await mkAdmin("m07ed", "WAITLIST_ADMIN", "MODERATION_ADMIN");
    const sess = new Map();
    const login = async (u) => { if (!sess.has(u.user_id)) { const r = await h.request("POST", "/api/platform/login", { email: u.email, password: PASSWORD }); sess.set(u.user_id, { cookie: r.cookie, csrf: r.data.csrf_token }); } return sess.get(u.user_id); };
    const pAPI = async (u, m, p, b, st = 201) => { const r = await h.request(m, p, b, await login(u)); assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(r.data)}`); return r.data; };
    const platformPage = async (u, vp = { width: 1280, height: 900 }, name = "platform") => { const p = await open([], vp, name, "/platform.html"); await p.getByLabel("อีเมล").fill(u.email); await p.getByLabel("รหัสผ่าน").fill(PASSWORD); await p.getByRole("button", { name: "เข้าสู่ระบบ", exact: true }).click(); await p.locator("[data-tab]").first().waitFor(); return p; };
    const n1 = await pAPI(ED, "POST", "/api/platform/privacy-notices", { purpose: "WAITLIST_PROCESSING", body: "ประกาศความเป็นส่วนตัวสังเคราะห์: เก็บชื่อและช่องทางติดต่อเพื่อติดต่อกลับเรื่องการเปิดเครือข่ายเท่านั้น" });
    await pAPI(ED, "POST", `/api/platform/privacy-notices/${n1.id}/activate`, {});
    const n2 = await pAPI(ED, "POST", "/api/platform/privacy-notices", { purpose: "WAITLIST_MARKETING", body: "ประกาศสังเคราะห์: ขอความยินยอมรับข่าวสารแยกต่างหาก ถอนได้ทุกเมื่อ" });
    await pAPI(ED, "POST", `/api/platform/privacy-notices/${n2.id}/activate`, {});
    await admin.query("UPDATE platform_settings SET value='true' WHERE key IN ('waitlist_collection_active','public_directory_active')");

    // ---------------------------------------------------------------- 1. N0 landing page, keyboard only
    step = "landing keyboard";
    const lp = await open([], { width: 1280, height: 900 }, "landing", "/n0-register.html?type=technician");
    await lp.getByText("เปิดรับลงทะเบียนล่วงหน้าแล้ว").waitFor();
    await lp.keyboard.press("Tab");
    assert.equal(await lp.evaluate(() => document.activeElement.className), "skip", "the first Tab stop is the skip link");
    await lp.keyboard.press("Enter");
    assert.equal(await lp.evaluate(() => document.activeElement.id), "main", "the skip link moves focus to the main content");
    const seen = [];
    for (let i = 0; i < 60 && !seen.includes("join-submit"); i++) { await lp.keyboard.press("Tab"); seen.push(await lp.evaluate(() => document.activeElement.name || document.activeElement.id || document.activeElement.tagName)); }
    const order = ["segment", "name", "contact", "province", "trade", "consent_processing", "consent_marketing", "join-submit"].map((k) => seen.indexOf(k));
    assert.ok(order.every((i, n) => i >= 0 && (n === 0 || i > order[n - 1])), `form fields are reachable by keyboard in reading order: ${seen.join(",")}`);
    assert.ok(!seen.includes("website"), "the honeypot is not reachable by keyboard");
    await lp.getByLabel("ชื่อที่ใช้เรียก").fill("ช่างทดสอบ");
    await lp.getByLabel("อีเมล", { exact: true }).fill("keyboard@example.test");
    await lp.getByLabel(/ฉันยอมรับให้เก็บชื่อและช่องทางติดต่อ/).focus();
    await lp.keyboard.press("Space");
    await lp.getByRole("button", { name: "ลงทะเบียนล่วงหน้า" }).focus();
    await lp.keyboard.press("Enter");
    await mailbox.confirmPage(lp);
    await lp.locator("#join-done").waitFor({ state: "visible" });
    assert.equal(await lp.evaluate(() => document.activeElement.id), "join-done", "focus moves to the result message");
    assert.equal((await admin.query("SELECT count(*)::int n FROM waitlist_consents WHERE purpose='WAITLIST_MARKETING'")).rows[0].n, 0, "marketing consent stays off unless chosen");
    await a11y(lp, "n0-landing-after-submit");
    await shot(lp, "m07-n0-landing-desktop.png");
    const lpm = await open([], { width: 390, height: 844 }, "landing-mobile", "/n0-register.html?type=technician");
    await lpm.getByText("เปิดรับลงทะเบียนล่วงหน้าแล้ว").waitFor();
    await noOverflow(lpm, "landing mobile"); await a11y(lpm, "n0-landing-mobile"); await shot(lpm, "m07-n0-landing-mobile.png");

    // ---------------------------------------------------------------- 2. activation kill switch
    step = "kill switch";
    await admin.query("UPDATE platform_settings SET value='false' WHERE key='waitlist_collection_active'");
    const blocked = await lp.evaluate(async () => (await fetch("/api/public/waitlist", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "TECHNICIAN", name: "x", contact: "late@example.test", consent_processing: true, notice_version: 1 }) })).status);
    assert.equal(blocked, 403, "switching the owner flag off blocks submissions at once");
    await lp.reload(); await lp.getByText("ขณะนี้ยังไม่เปิดรับลงทะเบียน").first().waitFor();
    assert.equal(await lp.getByLabel("ชื่อที่ใช้เรียก").isDisabled(), true);
    assert.equal((await admin.query("SELECT count(*)::int n FROM waitlist_entries WHERE contact_value='late@example.test'")).rows[0].n, 0);
    await shot(lp, "m07-n0-landing-kill-switch.png");

    // ---------------------------------------------------------------- 3. portfolio images end to end (provider UI -> moderation UI -> public directory)
    step = "images";
    const sfx = crypto.randomUUID().slice(0, 6), free = `free-${sfx}`;
    const AP = await mkAdmin("m07ap", "MONETIZATION_EDIT", "MONETIZATION_APPROVE", "MONETIZATION_ACTIVATE", "MODERATION_ADMIN");
    await pAPI(AP, "POST", "/api/platform/plans", { code: free, name: free, features: { storefront: true, provider_network: true, public_profile: true }, limits: {}, price_satang: 0, billing_period: "MONTHLY", self_service: true, active: true });
    const owner = await h.register("m07o");
    await pAPI(AP, "POST", `/api/platform/tenants/${owner.tenant_id}/subscription`, { action: "start", plan_code: free, mode: "grant", reason: "synthetic authorized grant" });
    await must("POST", "/api/network/provider", { display_name: "ร้านทดสอบ M07", description: "ร้านบริการแอร์" }, owner, 201);
    await admin.query("ALTER TABLE provider_profiles DISABLE TRIGGER provider_profiles_guard");
    await admin.query("UPDATE provider_profiles SET participation='ACTIVE' WHERE owner_tenant_id=$1", [owner.tenant_id]);
    await admin.query("ALTER TABLE provider_profiles ENABLE TRIGGER provider_profiles_guard");
    const a = await open([["ff_session", owner.cookie.split("=")[1]]], { width: 1280, height: 900 }, "owner");
    await nav(a, "เครือข่ายผู้ให้บริการ");
    await a.getByRole("button", { name: "สร้างโปรไฟล์", exact: true }).click();
    const pf = dlg(a, "สร้างโปรไฟล์สาธารณะ");
    await pf.getByLabel(/ชื่อลิงก์/).fill(`shop-m07-${sfx}`); await pf.getByLabel(/หัวข้อแนะนำตัว/).fill("ล้างและซ่อมแอร์"); await pf.getByLabel("แนะนำตัวและบริการ").fill("ทีมช่างประสบการณ์สูง");
    await pf.getByRole("button", { name: "บันทึกฉบับร่าง", exact: true }).click();
    await a.locator('[data-completeness="incomplete"]').waitFor();
    await a.getByText("✗ ประเภทบริการ").waitFor();
    await a.getByText("ไม่ใช่คะแนน", { exact: false }).waitFor();
    await a.getByRole("button", { name: "เพิ่มผลงาน" }).click();
    await dlg(a, "เพิ่มผลงาน").getByLabel("ชื่อผลงาน").fill("ล้างแอร์คอนโด");
    await dlg(a, "เพิ่มผลงาน").getByRole("button", { name: "บันทึก", exact: true }).click();
    await a.getByRole("button", { name: "เพิ่มรูป" }).click();
    const png = path.join(dir, "synthetic-portfolio.png");
    fs.writeFileSync(png, realPng());
    await dlg(a, "เพิ่มรูปผลงาน").getByLabel(/ไฟล์รูป/).setInputFiles(png);
    await dlg(a, "เพิ่มรูปผลงาน").getByRole("button", { name: "อัปโหลด", exact: true }).click();
    await a.getByText("รอตรวจ", { exact: false }).first().waitFor();
    fs.rmSync(png, { force: true });
    await a.getByRole("button", { name: "ส่งตรวจเพื่อเผยแพร่" }).click();
    await a.locator('[data-public-profile="PENDING_REVIEW"]').waitFor();
    await a11y(a, "provider-profile-with-image");
    await shot(a, "m07-provider-profile-image.png");
    const ped = await platformPage(ED, { width: 1280, height: 900 }, "platform");
    await tab(ped, "ตรวจโปรไฟล์สาธารณะ");
    await ped.getByRole("button", { name: "อนุมัติเผยแพร่" }).click();
    await toastText(ped, "บันทึกแล้ว");
    await ped.getByText("image/png").first().waitFor();
    await ped.getByRole("button", { name: "ดูรูป" }).click();
    const prev = ped.getByRole("dialog").locator("img");
    await prev.waitFor();
    assert.ok(await prev.evaluate((i) => i.complete && i.naturalWidth === 48), "the moderator sees the real image");
    await ped.keyboard.press("Escape");
    assert.equal(await ped.getByRole("dialog").count(), 0, "Escape closes the dialog");
    await ped.getByRole("button", { name: "อนุมัติ", exact: true }).first().click();
    await toastText(ped, "อนุมัติรูปแล้ว");
    await a11y(ped, "platform-image-moderation");
    await shot(ped, "m07-platform-image-moderation.png");
    // FF-PUBLIC-TRUST-001 / SYS-03: the registration page no longer shows a directory; the approved image is public through the directory API and its image route
    const list = await (await fetch(`${origin}/api/public/providers`)).json();
    const detail = await (await fetch(`${origin}/api/public/providers/${list.items[0].slug}`)).json();
    const imageId = detail.portfolio.flatMap((w) => w.images || [])[0];
    assert.ok(imageId, "the approved image is listed publicly");
    const image = await fetch(`${origin}/api/public/providers/${list.items[0].slug}/images/${imageId}`);
    assert.equal(image.status, 200); assert.match(image.headers.get("content-type"), /image/png/);

    // ---------------------------------------------------------------- 4. dialogs: focus, Escape, destructive confirmation
    step = "dialogs";
    await a.reload();
    await nav(a, "เครือข่ายผู้ให้บริการ");
    const opener = a.getByRole("button", { name: "ยกเลิกการเผยแพร่" });
    await opener.focus();
    await a.keyboard.press("Enter");
    await a.getByRole("dialog").waitFor();
    await a.keyboard.press("Escape");
    assert.equal(await a.evaluate(() => document.activeElement?.textContent?.trim()), "ยกเลิกการเผยแพร่", "closing a dialog returns focus to its opener");
    assert.equal((await admin.query("SELECT status FROM public_profiles WHERE slug=$1", [`shop-m07-${sfx}`])).rows[0].status, "PUBLISHED", "dismissing a destructive confirmation changes nothing");

    // ---------------------------------------------------------------- 5. offline behaviour, service worker shell, logout cache clearing
    step = "offline";
    await a.evaluate(() => navigator.serviceWorker.ready);
    await a.evaluate(async () => { await caches.open("other-app"); await fetch("/styles.css?case=private"); });
    assert.equal(await a.evaluate(async () => !!await caches.match("/styles.css?case=private")), false);
    const cached = await a.evaluate(async () => { const out = []; for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) out.push(new URL(r.url).pathname); return out; });
    assert.ok(cached.length > 0 && cached.every((u) => !u.startsWith("/api/")), `only static files are cached: ${cached.join(",")}`);
    await a.context().setOffline(true);
    await a.getByRole("navigation", { name: "เมนูหลัก" }).getByRole("button", { name: "ลูกค้าและสถานที่", exact: true }).click();
    await a.getByText("เชื่อมต่อไม่ได้", { exact: false }).first().waitFor();
    assert.equal(await a.locator("#toast").getByText("บันทึกแล้ว").count(), 0, "offline never reports success");
    await shot(a, "m07-offline-error.png");
    await a.context().setOffline(false);
    await a.getByRole("button", { name: "ลองอีกครั้ง" }).click();
    await a.locator("#main h1").first().waitFor();
    await a.context().setOffline(true);
    await a.reload();
    assert.match(await a.title(), /FindFix/, "the cached shell opens offline");
    await a.context().setOffline(false);
    await a.reload();
    await a.locator("nav[aria-label='เมนูหลัก']").waitFor();
    await a.getByRole("button", { name: "ออกจากระบบ" }).click();
    await a.locator("#app").waitFor();
    await a.waitForFunction(async () => !(await caches.keys()).some(k => k.startsWith("findfix-shell-")), null, { timeout: 5000 });
    assert.deepEqual(await a.evaluate(() => caches.keys()), ["other-app"], "logout removes every FindFix shell cache and preserves sibling apps");

    for (const [k] of [["real_billing_enabled"]]) assert.equal((await admin.query("SELECT value FROM platform_settings WHERE key=$1", [k])).rows[0].value, false);
    fs.writeFileSync(path.join(dir, "m07-accessibility.json"), JSON.stringify({ note: "Automated: structural checks + WCAG 2 text contrast from rendered styles + keyboard-only landing flow + dialog focus/Escape. Manual screen-reader and real-device testing NOT performed.", pages: audit }, null, 2));
    assert.deepEqual(errors, [], "no unexpected browser console or page errors");
    console.log(`M07 browser journey PASS (${audit.length} audits incl. contrast, 0 issues)`);
  } catch (e) {
    console.error(`M07 browser journey FAILED at step: ${step}`);
    if (errors.length) console.error("browser errors:", errors);
    for (const [i, p] of pages.entries()) await p.screenshot({ path: path.join(failures, `m07-failure-${i}.png`), fullPage: true }).catch(() => {});
    throw e;
  } finally {
    await browser.close();
    mailbox.close();
    await h.close();
    await admin.end();
  }
}
withTestDatabase(run).catch((e) => { console.error(e.stack || e.message); process.exitCode = 1; });
