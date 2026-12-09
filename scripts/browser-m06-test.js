"use strict";
// M06 browser journeys on a real PostgreSQL test database with SYNTHETIC data only: public landing page and waitlist, platform control center (waitlist, Founding program, moderation,
// versioned policy with two-person approval), provider panels (Founding application, public profile), public directory, technician home (mobile, installable shell), tenant terms and consent.
// Structural accessibility AND colour-contrast audits run on every page visited; mobile pages are checked for horizontal overflow. Owner-only switches are flipped in the disposable database only.
const { chromium } = require("@playwright/test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { go } = require("./lib/nav.js");
const { Client } = require("pg");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { config } = require("../server/config");

const PASSWORD = "Synthetic-password-123";
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
async function run() {
  // This journey re-registers the same contact within seconds (duplicate handling); the N0 per-contact cool-down is covered by test/isolated/n0-hardening.test.js.
  process.env.N0_OTP_CONTACT_GAP_SECONDS = "0";
  process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
  const origin = config().origin;
  const dir = path.resolve(process.env.FF_EVIDENCE_DIR || "docs/evidence/m06");
  fs.mkdirSync(dir, { recursive: true });
  const failures = path.resolve(process.env.FF_FAILURE_DIR || ".local/browser-failures");
  fs.mkdirSync(failures, { recursive: true });
  const h = await harness();
  const mailbox = require("../test/support/waitlist-mailbox")();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const browser = await chromium.launch({ headless: true });
  const errors = [], pages = [], audit = [];
  const must = async (m, p, b, s, st, extra = {}) => {
    const r = await h.request(m, p, b, s, { "Idempotency-Key": crypto.randomUUID(), ...extra });
    assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const open = async (cookies, viewport, name, url = "/?login") => {
    const ctx = await browser.newContext({ viewport, locale: "th-TH", timezoneId: "Asia/Bangkok", acceptDownloads: true });
    if (cookies.length) await ctx.addCookies(cookies.map(([n, v]) => ({ name: n, value: v, url: origin, httpOnly: true, sameSite: "Strict" })));
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
    page.on("console", (m) => m.type() === "error" && !/status of (40[0-4]|409|410|429|503)/.test(m.text()) && errors.push(`${name}: ${m.text()}`));
    pages.push(page);
    await page.goto(origin + url);
    return page;
  };
  const tenantPage = (s, vp = { width: 1280, height: 900 }, name = "tenant") => open([["ff_session", s.cookie.split("=")[1]]], vp, name);
  const nav = async (page, label) => { await go(page, label); await page.locator("#main h1").first().waitFor(); await page.waitForLoadState("networkidle"); };
  const dlg = (page, name) => page.getByRole("dialog").filter({ has: page.getByRole("heading", { name }) });
  const toastText = (page, text) => page.locator("#toast").getByText(text).first().waitFor();
  const noOverflow = async (page, label) => {
    const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    assert.ok(o.sw <= o.cw + 1, `${label}: horizontal overflow ${o.sw} > ${o.cw}`);
  };
  const shot = (page, name) => page.screenshot({ path: path.join(dir, name), fullPage: true });
  // Structural + colour-contrast audit, in the page. Contrast uses the WCAG 2 ratio of the computed text colour against the nearest opaque ancestor background (gradients/images are skipped and counted).
  const a11y = async (page, label) => {
    await page.locator("h1").first().waitFor();
    await page.waitForLoadState("networkidle");
    const r = await page.evaluate(() => {
      const out = [], visible = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
      const name = (e) => (e.getAttribute("aria-label") || e.textContent || "").trim() || (e.getAttribute("aria-labelledby") && document.getElementById(e.getAttribute("aria-labelledby"))?.textContent.trim()) || "";
      if (document.querySelectorAll("main").length !== 1) out.push("expected exactly one <main>");
      if (!document.documentElement.lang) out.push("missing <html lang>");
      for (const b of document.querySelectorAll("button,[role=button],a[href]")) if (visible(b) && !name(b) && !b.querySelector("img[alt]")) out.push("control without an accessible name: " + b.outerHTML.slice(0, 80));
      for (const i of document.querySelectorAll("input:not([type=hidden]),select,textarea")) if (visible(i) && !(i.closest("label") || i.getAttribute("aria-label") || i.getAttribute("aria-labelledby") || (i.id && document.querySelector(`label[for="${i.id}"]`)))) out.push("form control without a label: " + i.outerHTML.slice(0, 80));
      for (const m of document.querySelectorAll("img")) if (!m.hasAttribute("alt")) out.push("image without alt");
      const ids = [...document.querySelectorAll("[id]")].map((e) => e.id), dup = ids.filter((v, i) => ids.indexOf(v) !== i);
      if (dup.length) out.push("duplicate ids: " + [...new Set(dup)].join(","));
      for (const t of document.querySelectorAll("table")) if (visible(t) && [...t.querySelectorAll("th")].some((th) => !th.getAttribute("scope"))) out.push("table header without scope");
      let last = 0;
      for (const hd of document.querySelectorAll("main h1,main h2,main h3,main h4,#main h1,#main h2,#main h3,#main h4")) { const l = Number(hd.tagName[1]); if (last && l > last + 1) out.push(`heading level jumps h${last} to h${l}: ${hd.textContent.slice(0, 40)}`); last = l; }
      if (!document.querySelector("h1")) out.push("no h1");
      for (const d of document.querySelectorAll("dialog[open]")) { if (!d.querySelector("h2")) out.push("dialog without heading"); if (!d.contains(document.activeElement)) out.push("focus is outside the open dialog"); }
      // contrast
      const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r, g, b, a }; };
      const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const bgOf = (el) => { for (let n = el; n; n = n.parentElement) { const cs = getComputedStyle(n); if (cs.backgroundImage !== "none") return null; const c = parse(cs.backgroundColor); if (c && c.a >= 0.99) return c; if (c && c.a > 0) return { r: c.r, g: c.g, b: c.b, a: 1 }; } return { r: 255, g: 255, b: 255, a: 1 }; };
      let checked = 0, skipped = 0;
      const seen = new Set();
      for (const el of document.querySelectorAll("body *")) {
        if (!visible(el) || ["SCRIPT", "STYLE", "OPTION", "svg", "path"].includes(el.tagName)) continue;
        const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        if (!own) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === "hidden" || Number(cs.opacity) < 0.5 && false) continue;
        const fg = parse(cs.color), bg = bgOf(el);
        if (!fg || !bg) { skipped++; continue; }
        const L1 = lum(fg), L2 = lum(bg), ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
        const size = parseFloat(cs.fontSize), bold = Number(cs.fontWeight) >= 700, large = size >= 24 || (size >= 18.66 && bold);
        const need = large ? 3 : 4.5;
        checked++;
        const disabled = el.closest("[disabled],fieldset:disabled");
        if (ratio < need && !disabled) { const k = `${cs.color}|${cs.backgroundColor}|${el.className}`; if (!seen.has(k)) { seen.add(k); out.push(`low contrast ${ratio.toFixed(2)}:1 (<${need}) for "${el.textContent.trim().slice(0, 30)}" ${cs.color} on ${bg.r},${bg.g},${bg.b}`); } }
      }
      return { out, checked, skipped };
    });
    audit.push({ page: label, issues: r.out.length, contrast_checked: r.checked, contrast_skipped: r.skipped });
    assert.deepEqual(r.out, [], `${label}: accessibility issues`);
  };
  const menuOf = async (page) => { await page.locator('nav[aria-label="เมนูหลัก"] button').first().waitFor(); return page.evaluate(() => [...document.querySelectorAll('nav[aria-label="เมนูหลัก"] button')].map((b) => b.lastChild.textContent.trim())); };
  const tab = async (page, label) => { await page.locator("[data-tab]").filter({ hasText: label }).first().click(); await page.waitForTimeout(250); await page.waitForLoadState("networkidle"); };
  let step = "setup";
  try {
    await admin.query("DELETE FROM auth_limits");
    await admin.query("UPDATE platform_settings SET value='false' WHERE key IN ('waitlist_collection_active','founding_applications_open','public_directory_active','policy_governance_active','real_billing_enabled')");
    const mkAdmin = async (suffix, role, ...scopes) => {
      const u = await h.register(suffix);
      await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,$2)", [u.user_id, role]);
      if (scopes.length) await admin.query("INSERT INTO platform_admin_scopes(user_id,scope) SELECT $1,x FROM unnest($2::text[]) x", [u.user_id, scopes]);
      return u;
    };
    const ED = await mkAdmin("m06ed", "admin", "WAITLIST_ADMIN", "FOUNDING_ADMIN", "MODERATION_ADMIN", "MONETIZATION_EDIT");
    const AP = await mkAdmin("m06ap", "admin", "MONETIZATION_APPROVE", "MONETIZATION_ACTIVATE", "MONETIZATION_EDIT");
    const sessions = new Map(); // one API session per admin (platform login is rate limited)
    const login = async (u) => { if (!sessions.has(u.user_id)) { const r = await h.request("POST", "/api/platform/login", { email: u.email, password: PASSWORD }); assert.equal(r.status, 201, JSON.stringify(r.data)); sessions.set(u.user_id, { cookie: r.cookie, csrf: r.data.csrf_token }); } return sessions.get(u.user_id); };
    const platformPage = async (u, vp = { width: 1280, height: 900 }, name = "platform") => {
      const p = await open([], vp, name, "/platform.html");
      await p.getByLabel("อีเมล").fill(u.email); await p.getByLabel("รหัสผ่าน").fill(PASSWORD);
      await p.getByRole("button", { name: "เข้าสู่ระบบ", exact: true }).click();
      await p.locator("[data-tab]").first().waitFor();
      return p;
    };
    const pAPI = async (u, m, p, b, st = 201) => { const r = await h.request(m, p, b, await login(u)); assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(r.data)}`); return r.data; };
    // tenants: a business provider on a free (synthetic) plan, a technician with a job
    const sfx = crypto.randomUUID().slice(0, 6), free = `free-${sfx}`, paid = `paid-${sfx}`;
    for (const [code, features, limits, price] of [[free, { storefront: true, provider_network: true, public_profile: true, booking_link: true }, { max_customers: 50 }, 0], [paid, { storefront: true, provider_network: true, public_profile: true, booking_link: true, finance: true }, {}, 99900]])
      await pAPI(AP, "POST", "/api/platform/plans", { code, name: code, features, limits, price_satang: price, billing_period: "MONTHLY", self_service: true, active: true });
    const owner = await h.register("m06o");
    await pAPI(AP, "POST", `/api/platform/tenants/${owner.tenant_id}/subscription`, { action: "start", plan_code: free, mode: "grant", reason: "synthetic authorized grant" });
    await must("PATCH", "/api/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, owner, 200);
    const svc = await must("POST", "/api/services", { name: "ล้างแอร์", price_satang: 50000, first_min: 60, additional_min: 30 }, owner, 201);
    const branch = await must("POST", "/api/branches", { name: "สาขาหลัก", address: "Synthetic" }, owner, 201);
    const tech = await h.invite(owner, "technician", "m06t");
    await must("POST", "/api/technicians", { user_id: tech.user_id, branch_id: branch.id, visible: true, work_start: 480, work_end: 1200, work_days: [0, 1, 2, 3, 4, 5, 6], max_jobs: 8, max_units: 20, service_ids: [svc.id] }, owner, 201);
    const cust = await must("POST", "/api/customers", { name: "คุณสมศรี", phone: "0811111111", email: "c@example.test" }, owner, 201);
    const site = await must("POST", "/api/sites", { name: "บ้านคุณสมศรี", address: "99 ถนนสมมติ กรุงเทพ", customer_id: cust.id }, owner, 201);
    const items = [{ service_id: svc.id, quantity: 1 }];
    const q = await must("POST", "/api/availability", { date: day(3), items }, owner, 201);
    await must("POST", "/api/jobs", { date: day(3), minute: 600, site_id: site.id, customer_id: cust.id, items, quote_fingerprint: q.quote_fingerprint, technician_id: tech.user_id }, owner, 201);

    // ---------------------------------------------------------------- 1. Landing page (closed) and waitlist
    step = "landing closed";
    const lp = await open([], { width: 1280, height: 900 }, "landing", "/n0-register.html");
    await lp.getByText("ขณะนี้ยังไม่เปิดรับลงทะเบียน").first().waitFor();
    await lp.locator("input[value=TECHNICIAN]").check({ force: true });
    assert.equal(await lp.getByLabel("ชื่อที่ใช้เรียก").isDisabled(), true, "the form is disabled while collection is inactive");
    await a11y(lp, "landing-closed");
    await shot(lp, "m06-landing-closed-desktop.png");
    // notices + owner switch (isolated synthetic database)
    const draft = await pAPI(ED, "POST", "/api/platform/privacy-notices", { purpose: "WAITLIST_PROCESSING", body: "ประกาศความเป็นส่วนตัวสังเคราะห์: เก็บชื่อและช่องทางติดต่อเพื่อติดต่อกลับเรื่องการเปิดเครือข่ายเท่านั้น" });
    await pAPI(ED, "POST", `/api/platform/privacy-notices/${draft.id}/activate`, {});
    const mk = await pAPI(ED, "POST", "/api/platform/privacy-notices", { purpose: "WAITLIST_MARKETING", body: "ประกาศสังเคราะห์: ขอความยินยอมรับข่าวสารแยกต่างหาก ถอนได้ทุกเมื่อ" });
    await pAPI(ED, "POST", `/api/platform/privacy-notices/${mk.id}/activate`, {});
    await admin.query("UPDATE platform_settings SET value='true' WHERE key='waitlist_collection_active'");
    step = "landing open";
    await lp.reload();
    await lp.getByText("เปิดรับลงทะเบียนล่วงหน้าแล้ว").first().waitFor();
    await lp.locator("input[value=TECHNICIAN]").check({ force: true });
    assert.equal(await lp.getByLabel("ชื่อที่ใช้เรียก").isDisabled(), false);
    await lp.getByLabel("ชื่อที่ใช้เรียก").fill("ช่างสมชาย");
    await lp.getByLabel("อีเมล", { exact: true }).fill("somchai@example.test");
    await lp.getByLabel(/จังหวัด/).selectOption("10");
    await lp.getByRole("button", { name: /ลงทะเบียนล่วงหน้า|ยืนยันและลงทะเบียน/ }).click();
    await lp.getByText("ต้องยอมรับ", { exact: false }).count();
    assert.equal(await lp.locator("#join-done").isHidden(), true, "the browser blocks submission without the required consent");
    await lp.getByLabel(/ฉันยอมรับให้เก็บชื่อและช่องทางติดต่อ/).check();
    await lp.getByRole("button", { name: /ลงทะเบียนล่วงหน้า|ยืนยันและลงทะเบียน/ }).click();
    await mailbox.confirmPage(lp);
    await lp.locator("#join-done").waitFor({ state: "visible" });
    const manageCode = (await lp.locator("#manage-code").textContent()).trim();
    assert.match(manageCode, /^[A-Za-z0-9_-]{20,}$/);
    const entry = (await admin.query("SELECT id,ref_code,contact_value FROM waitlist_entries WHERE contact_value='somchai@example.test'")).rows[0];
    assert.ok(entry);
    assert.equal((await admin.query("SELECT count(*)::int n FROM waitlist_consents WHERE entry_id=$1 AND purpose='WAITLIST_MARKETING'", [entry.id])).rows[0].n, 0, "the optional marketing consent was not given");
    await a11y(lp, "landing-done");
    await shot(lp, "m06-landing-success-desktop.png");
    // a friend arrives through the referral link, with marketing consent; a duplicate shows the same thank-you and no manage code
    const friend = await open([], { width: 390, height: 844 }, "landing-mobile", `/join.html?ref=${entry.ref_code}&utm_source=facebook&utm_campaign=founding`);
    await friend.getByText("เปิดรับลงทะเบียนล่วงหน้าแล้ว").first().waitFor();
    await friend.locator("input[value=BUSINESS]").check({ force: true });
    await friend.getByLabel("ชื่อร้านหรือธุรกิจ").fill("ร้านสมหญิง");
    await friend.getByLabel(/อีเมล/).first().fill("shop@example.test");
    await friend.getByLabel(/ฉันยอมรับให้เก็บชื่อและช่องทางติดต่อ/).check();
    await friend.getByLabel(/ฉันต้องการรับข่าวสาร/).check();
    await friend.getByRole("button", { name: /ลงทะเบียนล่วงหน้า|ยืนยันและลงทะเบียน/ }).click();
    await mailbox.confirmPage(friend);
    await friend.locator("#join-done").waitFor({ state: "visible" });
    const ref = (await admin.query("SELECT referred_by,source FROM waitlist_entries WHERE contact_value='shop@example.test'")).rows[0];
    assert.equal(ref.referred_by, entry.id, "referral attribution through the link");
    assert.equal(ref.source.utm_source, "facebook");
    assert.equal((await admin.query("SELECT count(*)::int n FROM waitlist_consents WHERE purpose='WAITLIST_MARKETING' AND status='GRANTED'")).rows[0].n, 1);
    await noOverflow(friend, "landing mobile");
    await a11y(friend, "landing-mobile-done");
    await shot(friend, "m06-landing-mobile.png");
    const dup = await open([], { width: 1280, height: 900 }, "landing-dup", "/n0-register.html");
    await dup.getByText("เปิดรับลงทะเบียนล่วงหน้าแล้ว").first().waitFor();
    await dup.locator("input[value=TECHNICIAN]").check({ force: true });
    await dup.getByLabel("ชื่อที่ใช้เรียก").fill("ซ้ำ"); await dup.getByLabel("อีเมล", { exact: true }).fill("Somchai@Example.test"); await dup.getByLabel(/ฉันยอมรับให้เก็บชื่อและช่องทางติดต่อ/).check();
    await dup.getByRole("button", { name: /ลงทะเบียนล่วงหน้า|ยืนยันและลงทะเบียน/ }).click();
    await mailbox.confirmPage(dup);
    await dup.getByText("อีเมลนี้ลงทะเบียนไว้แล้ว").waitFor();
    assert.equal(await dup.locator("#done-codes").isHidden(), true, "a verified repeat never replaces the original management credential");
    assert.equal((await admin.query("SELECT count(*)::int n FROM waitlist_entries WHERE contact_value='somchai@example.test'")).rows[0].n, 1);
    // data-subject rights through the page: export, withdraw marketing, delete with an in-page confirmation
    await lp.getByLabel("รหัสจัดการข้อมูล").fill(manageCode);
    const download = lp.waitForEvent("download");
    await lp.getByRole("button", { name: "ดาวน์โหลดข้อมูลของฉัน" }).click();
    assert.match((await download).suggestedFilename(), /findfix-waitlist-data/);
    await lp.getByRole("button", { name: "ลบข้อมูลของฉัน" }).click();
    await lp.getByRole("button", { name: "ยกเลิก" }).click();
    assert.equal((await admin.query("SELECT erased_at FROM waitlist_entries WHERE id=$1", [entry.id])).rows[0].erased_at, null, "cancelling the confirmation deletes nothing");
    await lp.getByRole("button", { name: "ลบข้อมูลของฉัน" }).click();
    await lp.getByRole("button", { name: "ยืนยันลบข้อมูล" }).click();
    await lp.getByText("ลบข้อมูลของคุณแล้ว").waitFor();
    assert.ok((await admin.query("SELECT erased_at FROM waitlist_entries WHERE id=$1", [entry.id])).rows[0].erased_at);

    // ---------------------------------------------------------------- 2. Platform control center: waitlist tab
    step = "platform waitlist";
    const ped = await platformPage(ED);
    await tab(ped, "รายชื่อรอเปิดตัว");
    await ped.getByText("shop@example.test").first().waitFor();
    assert.equal(await ped.getByText("somchai@example.test").count(), 0, "erased personal data is gone from the console");
    // FF-PUBLIC-TRUST-001: the console shows the configured switch AND what the public actually sees (with the reason when closed)
    await ped.getByText(/การรับลงทะเบียนสาธารณะ — ตั้งค่าไว้: เปิด · ผู้ใช้เห็นจริง: (เปิด|ปิด (.+))/).first().waitFor();
    await ped.getByText(/รับสมัคร Founding — ตั้งค่าไว้: .+ · ผู้ใช้เห็นจริง: .+/).first().waitFor();
    await ped.getByRole("button", { name: "เปลี่ยนสถานะ" }).first().click();
    await dlg(ped, "เปลี่ยนสถานะ").getByLabel("สถานะ").selectOption("CONTACTED");
    await dlg(ped, "เปลี่ยนสถานะ").getByRole("button", { name: "บันทึก", exact: true }).click();
    await ped.getByRole("cell", { name: "ติดต่อแล้ว" }).first().waitFor();
    await a11y(ped, "platform-waitlist");
    await shot(ped, "m06-platform-waitlist.png");

    // ---------------------------------------------------------------- 3. Founding program: platform side configuration, provider application, approval
    step = "founding";
    const prog = await pAPI(ED, "POST", "/api/platform/founding/programs", { name: "Founding Technician (ทดสอบ)", capacity: 2, eligibility: { provider_kinds: ["INDEPENDENT", "BUSINESS"] } });
    await pAPI(ED, "POST", `/api/platform/founding/programs/${prog.id}/open`, {});
    await admin.query("UPDATE platform_settings SET value='true' WHERE key='founding_applications_open'");
    await lp.reload();
    await lp.getByText("สมาชิกปัจจุบัน 0 จาก 2 ที่นั่ง").waitFor();
    await must("POST", "/api/network/provider", { display_name: "ร้านทดสอบ M06", description: "ร้านบริการแอร์" }, owner, 201);
    await admin.query("ALTER TABLE provider_profiles DISABLE TRIGGER provider_profiles_guard");
    await admin.query("UPDATE provider_profiles SET participation='ACTIVE' WHERE owner_tenant_id=$1", [owner.tenant_id]);
    await admin.query("ALTER TABLE provider_profiles ENABLE TRIGGER provider_profiles_guard");
    const a = await tenantPage(owner, { width: 1280, height: 900 }, "owner");
    await nav(a, "เครือข่ายผู้ให้บริการ");
    await a.locator('[data-founding="open"]').waitFor();
    await a.getByRole("button", { name: "สมัครเข้าร่วมโครงการ" }).click();
    await dlg(a, "สมัครเข้าร่วม Founding Technician").getByLabel("แนะนำตัวสั้น ๆ (ไม่บังคับ)").fill("ร้านแอร์ในกรุงเทพ");
    await dlg(a, "สมัครเข้าร่วม Founding Technician").getByRole("button", { name: "ส่งใบสมัคร", exact: true }).click();
    await a.locator('[data-founding="SUBMITTED"]').waitFor();
    await a11y(a, "provider-founding-submitted");
    await tab(ped, "Founding Technician");
    await ped.getByText("ร้านทดสอบ M06").first().waitFor();
    await ped.getByRole("button", { name: "อนุมัติ" }).first().click();
    await toastText(ped, "สมาชิกลำดับที่ 1");
    await a.reload();
    await nav(a, "เครือข่ายผู้ให้บริการ");
    await a.locator('[data-founding="member"]').waitFor();
    await a.getByText("สมาชิกลำดับที่ 1").first().waitFor();
    await a11y(ped, "platform-founding");
    await shot(ped, "m06-platform-founding.png");
    await shot(a, "m06-provider-founding-member.png");
    await lp.reload();
    await lp.getByText("สมาชิกปัจจุบัน 1 จาก 2 ที่นั่ง").waitFor();

    // ---------------------------------------------------------------- 4. Public profile: draft, submit, moderation, directory, report
    step = "public profile";
    await a.getByRole("button", { name: "สร้างโปรไฟล์", exact: true }).click();
    const pf = dlg(a, "สร้างโปรไฟล์สาธารณะ");
    await pf.getByLabel(/ชื่อลิงก์/).fill(`shop-m06-${sfx}`);
    await pf.getByLabel(/หัวข้อแนะนำตัว/).fill("ล้างและซ่อมแอร์ทั่วกรุงเทพ");
    await pf.getByLabel("แนะนำตัวและบริการ").fill("ทีมช่างประสบการณ์สูง รับงานบ้านและร้านค้า");
    await pf.getByRole("button", { name: "บันทึกฉบับร่าง", exact: true }).click();
    await a.locator('[data-public-profile="DRAFT"]').waitFor();
    assert.equal((await h.request("GET", `/api/public/providers/shop-m06-${sfx}`)).status, 404, "a draft is private");
    await a.getByRole("button", { name: "ส่งตรวจเพื่อเผยแพร่" }).click();
    await a.locator('[data-public-profile="PENDING_REVIEW"]').waitFor();
    await a11y(a, "provider-public-profile");
    await shot(a, "m06-provider-public-profile.png");
    await tab(ped, "ตรวจโปรไฟล์สาธารณะ");
    await ped.getByText(`shop-m06-${sfx}`).first().waitFor();
    await ped.getByRole("button", { name: "อนุมัติเผยแพร่" }).click();
    await toastText(ped, "บันทึกแล้ว");
    await a11y(ped, "platform-moderation");
    await shot(ped, "m06-platform-moderation.png");
    await admin.query("UPDATE platform_settings SET value='true' WHERE key='public_directory_active'");
    // SYS-03: the registration page lists no providers at all; the public directory API (used by the Marketplace) keeps the same guarantees
    await lp.reload();
    await lp.getByText("เปิดรับลงทะเบียนล่วงหน้าแล้ว").first().waitFor();
    assert.equal(await lp.locator("#directory").count(), 0, "the registration page has no provider directory");
    const listing = (await h.request("GET", "/api/public/providers")).data;
    assert.equal(listing.items.length, 1);
    assert.equal(listing.items[0].verified, false, "nothing is shown as verified without real verification");
    const detail = (await h.request("GET", `/api/public/providers/shop-m06-${sfx}`)).data;
    assert.match(detail.about, /ทีมช่างประสบการณ์สูง/);
    assert.equal(JSON.stringify(listing).includes("รีวิว"), false, "no rating is invented");
    assert.equal((await h.request("POST", `/api/public/providers/shop-m06-${sfx}/report`, { reason: "INACCURATE" })).status, 201);
    assert.equal((await admin.query("SELECT count(*)::int n FROM profile_reports")).rows[0].n, 1);
    await a.getByRole("button", { name: "ยกเลิกการเผยแพร่" }).click();
    await a.getByRole("dialog").getByRole("button", { name: "ยกเลิกการเผยแพร่", exact: true }).click();
    await a.locator('[data-public-profile="UNPUBLISHED"]').waitFor();
    assert.equal((await h.request("GET", `/api/public/providers/shop-m06-${sfx}`)).status, 404, "unpublish takes effect at once");

    // ---------------------------------------------------------------- 5. Technician app (mobile) and installable shell
    step = "technician app";
    const t = await tenantPage(tech, { width: 390, height: 844 }, "technician");
    assert.deepEqual((await menuOf(t)).slice(0, 2), ["หน้าแรกช่าง", "งานบริการ"]);
    await t.locator("#main h1").getByText("สวัสดี").waitFor();
    await t.getByText("นำทางไปยังลูกค้า").first().waitFor();
    await t.locator(".partner-featured").getByText(/ร้านรับงานเอง/).waitFor();
    await t.getByText("ยังไม่แสดงข้อมูลค่าตอบแทนในแอปช่าง", { exact: false }).waitFor();
    await t.getByText("การติดตามตำแหน่ง (GPS) และการแจ้งเตือนแบบ push ยังไม่เปิดใช้", { exact: false }).waitFor();
    const destination = new URL(await t.getByRole("link", { name: "นำทางไปยังลูกค้า" }).first().getAttribute("href"));
    assert.equal(destination.origin, "https://www.google.com");
    assert.ok(destination.searchParams.get("destination")?.trim());
    await noOverflow(t, "technician home");
    await a11y(t, "technician-home");
    for (const width of [320, 360, 390, 430, 768, 1024, 1440]) {
      await t.setViewportSize({ width, height: 844 });
      await noOverflow(t, `technician home at ${width}px`);
      if ([320, 390, 768, 1440].includes(width)) await shot(t, `partner-home-${width}.png`);
    }
    await t.setViewportSize({ width: 390, height: 844 });
    await shot(t, "m06-technician-home-mobile.png");
    await t.locator(".partner-featured").getByRole("button", { name: "เปิดงาน", exact: true }).click();
    await t.getByRole("dialog").getByText("นัดหมาย", { exact: true }).waitFor();
    await shot(t, "partner-job-detail-390.png");
    await t.getByRole("button", { name: "ปิดหน้าต่าง" }).click();
    assert.equal(await t.locator('link[rel="manifest"]').count(), 1);
    const manifest = await (await t.request.get(origin + "/manifest.webmanifest")).json();
    assert.equal(manifest.display, "standalone");
    await t.evaluate(() => navigator.serviceWorker.ready);
    assert.equal(await t.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.scriptURL?.endsWith("/sw.js")), true, "the shell service worker is active");
    const cached = await t.evaluate(async () => { const keys = await caches.keys(); const urls = []; for (const k of keys) for (const r of await (await caches.open(k)).keys()) urls.push(new URL(r.url).pathname); return urls; });
    assert.equal(cached.some((u) => u.startsWith("/api/")), false, "API responses are never cached by the service worker");
    await nav(t, "งานบริการ");
    await a11y(t, "technician-jobs");

    // ---------------------------------------------------------------- 6. Versioned policy with two-person approval (platform UI), tenant terms and consent
    step = "policies";
    await admin.query("UPDATE platform_settings SET value='true' WHERE key='policy_governance_active'");
    const v1 = await pAPI(ED, "POST", "/api/platform/policies", { kind: "PLAN", policy_key: free, body: { features: { storefront: true, provider_network: true, public_profile: true, booking_link: true }, limits: { max_customers: 50 }, price_satang: 0 } });
    await pAPI(AP, "POST", `/api/platform/policies/${v1.id}/approve`, {}); await pAPI(AP, "POST", `/api/platform/policies/${v1.id}/activate`, {});
    const vPaid = await pAPI(ED, "POST", "/api/platform/policies", { kind: "PLAN", policy_key: paid, body: { features: { storefront: true, provider_network: true, public_profile: true, booking_link: true, finance: true }, limits: {}, price_satang: 99900, billing_period: "MONTHLY" } });
    await pAPI(AP, "POST", `/api/platform/policies/${vPaid.id}/approve`, {}); await pAPI(AP, "POST", `/api/platform/policies/${vPaid.id}/activate`, {});
    const ped2 = await platformPage(ED, { width: 1280, height: 900 }, "platform-editor");
    await tab(ped2, "นโยบายราคาและสิทธิ์");
    await ped2.getByText("สวิตช์กำกับนโยบาย (ของเจ้าของระบบ): เปิด").waitFor();
    await ped2.getByRole("button", { name: "ร่างนโยบายใหม่" }).click();
    const pd = dlg(ped2, "ร่างนโยบาย");
    await pd.getByLabel("ประเภท").selectOption("PLAN");
    await pd.getByLabel(/รหัสนโยบาย/).fill(free);
    await pd.getByLabel(/เนื้อหา \(JSON\)/).fill(JSON.stringify({ features: { storefront: true, provider_network: true, public_profile: true, booking_link: true }, limits: { max_customers: 30 }, price_satang: 0 }));
    await pd.getByRole("button", { name: "บันทึกร่าง", exact: true }).click();
    await ped2.getByRole("cell", { name: "ร่าง", exact: true }).first().waitFor();
    assert.equal(await ped2.getByRole("button", { name: "อนุมัติ", exact: true }).count() >= 1, true);
    await ped2.getByRole("button", { name: "อนุมัติ", exact: true }).first().click();
    await toastText(ped2, "ไม่มีสิทธิ์เฉพาะ"); // the drafter holds no approval scope; the creator-cannot-approve rule is proven in the integration test
    const pap = await platformPage(AP, { width: 1280, height: 900 }, "platform-approver");
    await tab(pap, "นโยบายราคาและสิทธิ์");
    await pap.getByRole("button", { name: "อนุมัติ", exact: true }).first().click();
    await toastText(pap, "บันทึกแล้ว");
    await pap.getByRole("button", { name: "เปิดใช้" }).first().click();
    await dlg(pap, "เปิดใช้เวอร์ชันนี้").getByRole("button", { name: "เปิดใช้", exact: true }).click();
    await pap.getByRole("cell", { name: "ใช้งาน" }).first().waitFor();
    await pap.waitForFunction(() => !document.querySelector("dialog[open]"));
    await a11y(pap, "platform-policies");
    await shot(pap, "m06-platform-policies.png");
    // existing subscribers keep their terms; the tenant is pinned to the baseline, then consents explicitly
    const sub = await tenantPage(owner, { width: 1280, height: 900 }, "owner-subscription");
    await nav(sub, "แพ็กเกจและบิล");
    await sub.locator('[data-terms="pinned"]').waitFor();
    await sub.getByText("มีเงื่อนไขฉบับใหม่", { exact: false }).waitFor();
    await sub.getByRole("button", { name: "ดูและยอมรับเงื่อนไขใหม่" }).click();
    const adopt = dlg(sub, "เงื่อนไขฉบับใหม่");
    await adopt.getByRole("button", { name: "ยอมรับ", exact: true }).click();
    await adopt.getByText("ต้องติ๊กยอมรับก่อน").waitFor();
    await adopt.getByLabel("ฉันยอมรับเงื่อนไขฉบับใหม่").check();
    await adopt.getByRole("button", { name: "ยอมรับ", exact: true }).click();
    await toastText(sub, "บันทึกแล้ว");
    assert.equal((await admin.query("SELECT count(*)::int n FROM terms_consents WHERE tenant_id=$1 AND kind='ADOPT_TERMS'", [owner.tenant_id])).rows[0].n, 1);
    // SYS-01 FF-007: plans are chosen from the comparison cards at the top of the page.
    await sub.locator(`[data-plan="${paid}"]`).getByRole("button", { name: /^(เลือก|อัปเกรดเป็น) / }).click();
    const up = dlg(sub, new RegExp("ขอเปลี่ยนเป็น"));
    await up.getByText("999.00", { exact: false }).waitFor();
    await up.getByRole("button", { name: "ส่งคำขอ", exact: true }).click();
    await up.getByText("ต้องติ๊กยอมรับก่อนส่งคำขอ").waitFor();
    await up.getByLabel("ฉันยอมรับราคาและเงื่อนไขของแพ็กเกจนี้").check();
    await up.getByRole("button", { name: "ส่งคำขอ", exact: true }).click();
    await toastText(sub, "บันทึกแล้ว");
    for (let i = 0; i < 50 && !(await admin.query("SELECT 1 FROM terms_consents WHERE tenant_id=$1 AND kind='UPGRADE'", [owner.tenant_id])).rowCount; i++) await new Promise((r) => setTimeout(r, 100)); // the earlier toast text is still on screen: wait for the stored consent itself
    assert.equal((await admin.query("SELECT count(*)::int n FROM terms_consents WHERE tenant_id=$1 AND kind='UPGRADE'", [owner.tenant_id])).rows[0].n, 1);
    assert.equal((await admin.query("SELECT count(*)::int n FROM billing_invoices WHERE tenant_id=$1", [owner.tenant_id])).rows[0].n, 0, "no charge or invoice");
    await a11y(sub, "tenant-subscription-terms");
    await shot(sub, "m06-tenant-terms.png");

    // ---------------------------------------------------------------- 7. Responsive pass (mobile) and gates
    step = "responsive";
    const pm = await platformPage(ED, { width: 390, height: 844 }, "platform-mobile");
    for (const label of ["รายชื่อรอเปิดตัว", "Founding Technician", "ตรวจโปรไฟล์สาธารณะ", "นโยบายราคาและสิทธิ์"]) { await tab(pm, label); await noOverflow(pm, "platform " + label); }
    await shot(pm, "m06-platform-mobile.png");
    const om = await tenantPage(owner, { width: 390, height: 844 }, "owner-mobile");
    await nav(om, "เครือข่ายผู้ให้บริการ"); await noOverflow(om, "provider panels mobile"); await a11y(om, "provider-panels-mobile");
    await nav(om, "แพ็กเกจและบิล"); await noOverflow(om, "subscription mobile");
    await shot(om, "m06-provider-mobile.png");
    for (const key of ["real_billing_enabled"]) assert.equal((await admin.query("SELECT value FROM platform_settings WHERE key=$1", [key])).rows[0].value, false);
    assert.equal((await admin.query("SELECT count(*)::int n FROM notifications WHERE channel IN ('EMAIL','SMS','LINE','PUSH') AND status IN ('sent','delivered') AND provider NOT IN ('local-sandbox','in-app')")).rows[0].n, 0, "nothing was sent anywhere");
    fs.writeFileSync(path.join(dir, "m06-accessibility.json"), JSON.stringify({ note: "Structural checks (names, labels, landmarks, headings, table scope, dialog focus) plus WCAG 2 text colour contrast (4.5:1 normal, 3:1 large) computed from rendered styles; gradients/images skipped and counted. Screen-reader behaviour and real-device testing NOT RUN.", pages: audit }, null, 2));
    assert.deepEqual(errors, [], "no unexpected browser console or page errors");
    console.log(`M06 browser journey PASS (${audit.length} audits incl. contrast, 0 issues)`);
  } catch (e) {
    console.error(`M06 browser journey FAILED at step: ${step}`);
    if (errors.length) console.error("browser errors:", errors);
    for (const [i, p] of pages.entries()) await p.screenshot({ path: path.join(failures, `m06-failure-${i}.png`), fullPage: true }).catch(() => {});
    throw e;
  } finally {
    await browser.close();
    mailbox.close();
    await h.close();
    await admin.end();
  }
}
withTestDatabase(run).catch((e) => {
  console.error(e.stack || e.message);
  process.exitCode = 1;
});
