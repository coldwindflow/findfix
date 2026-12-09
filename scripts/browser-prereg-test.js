"use strict";
// SYS-03 pre-registration journeys in a real browser against the REAL N0 edge (server/n0.js) on a disposable N0 database with SYNTHETIC data only.
// Nothing external is contacted: the e-mail gateway is a local stub, Turnstile verification is a local verify endpoint and the Cloudflare widget script is answered from the test
// (route interception), so every request that matters (OTP, siteverify, consent, persistence, ledger, erasure) still goes through the production code.
// Covers: opening gate, four visitor journeys, client validation, human verification, e-mail OTP, persistence, duplicate prevention, attribution and referral, confirmation,
// data-subject export / withdrawal / deletion with the verified ledger, accessibility + contrast + overflow on mobile and desktop. Needs the N0 test cluster (N0_TEST_ENV_FILE).
const { chromium } = require("@playwright/test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { database } = require("../server/db");
const { createN0App } = require("../server/n0");
const { otp } = require("../server/integrations");
const { createEmailOtpAdapter } = require("../server/otp-email");
const { createLedger } = require("../server/n0-ledger");
const wa = require("../server/waitlist-admin");
const { createOperator } = require("./n0-provision");
const { run: adminRun } = require("./n0-admin");
const { makeN0Db, dropDb, ledgerSetup, initLedger } = require("../test/isolated/n0-support");
const { auditPage } = require("./lib/browser-audit");

const evidence = path.resolve(process.env.FF_EVIDENCE_DIR || fs.mkdtempSync(path.join(os.tmpdir(), "ff-prereg-")));
const failures = path.resolve(process.env.FF_FAILURE_DIR || ".local/browser-failures");
fs.mkdirSync(evidence, { recursive: true }); fs.mkdirSync(failures, { recursive: true });
let passed = 0;
const check = (name, ok, detail = "") => { if (!ok) throw new Error(`FAIL ${name} ${detail}`); passed++; console.log(`  ok  ${name}`); };
const listen = (server, port = 0) => new Promise((r) => server.listen(port, "127.0.0.1", () => r(server)));
const WIDGET = `window.turnstile = { n: 0, render(sel, o) { this.cb = o.callback; this.deliver(); return "w1"; }, reset() { this.deliver(); },
  deliver() { this.n++; const t = "synthetic-ok-" + this.n + "-" + Math.random().toString(36).slice(2, 12); setTimeout(() => this.cb(t), 30); } };`;

async function run() {
  process.env.N0_OTP_CONTACT_GAP_SECONDS = "0";
  const n0 = await makeN0Db(), ls = ledgerSetup(n0, { mirror: true });
  await initLedger(n0, ls);
  const owner = new Client({ connectionString: n0.ownerUrl }); await owner.connect();
  const db = database(n0.appUrl);
  const browser = await chromium.launch({ channel: "chromium" });
  const servers = [];
  let currentPage = null;
  try {
    // ----- local stand-ins: e-mail gateway and Turnstile verification
    const sent = [];
    const gateway = await listen(http.createServer((req, res) => { let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => { sent.push(JSON.parse(d)); res.setHeader("Content-Type", "application/json"); res.end("{}"); }); })); servers.push(gateway);
    otp.clear(); otp.register(createEmailOtpAdapter({ endpoint: `http://127.0.0.1:${gateway.address().port}/send`, secret: "synthetic-gateway-secret-0123456789" }));
    const verified = [];
    const verifier = await listen(http.createServer((req, res) => { let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => {
      const token = new URLSearchParams(d).get("response") || "";
      verified.push(token);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(token.startsWith("synthetic-ok-") ? { success: true, hostname: "127.0.0.1", action: "waitlist_otp", challenge_ts: new Date().toISOString() } : { success: false, "error-codes": ["invalid-input-response"] }));
    }); })); servers.push(verifier);

    // ----- the N0 edge with its verified ledger, human verification and e-mail OTP
    wa.setLedger(createLedger(ls.opts));
    const cfg = { origin: "http://127.0.0.1:0", trustProxy: false, turnstile: { secret: "0x4AAAAAAA-synthetic-browser-secret", siteKey: "0x4AAAAAAA-synthetic-site", hostname: "127.0.0.1", action: "waitlist_otp", maxAgeSeconds: 300, verifyUrl: `http://127.0.0.1:${verifier.address().port}/siteverify` } };
    const edge = await listen(http.createServer(createN0App(db, cfg))); servers.push(edge);
    const origin = cfg.origin = `http://127.0.0.1:${edge.address().port}`;

    // ----- the owner-side set-up exactly as an operator does it (CLI), collection stays OFF until the scenario opens it
    const token = await createOperator({ N0_OWNER_DATABASE_URL: n0.ownerUrl }, "browser-admin", "ADMIN");
    const env = { ...ls.env, N0_ADMIN_DATABASE_URL: n0.adminUrl, N0_DATABASE_NAME: n0.name, N0_ADMIN_TOKEN: token, TRACKING_LINK_KEY: process.env.TRACKING_LINK_KEY };
    const cli = (...args) => adminRun(args, env);
    for (const [purpose, body] of [["WAITLIST_PROCESSING", "ประกาศความเป็นส่วนตัวสังเคราะห์: เก็บชื่อ อีเมล จังหวัด และบริการที่สนใจเพื่อติดต่อกลับเรื่องการเปิดเครือข่าย"], ["WAITLIST_MARKETING", "ขอความยินยอมสังเคราะห์สำหรับข่าวสาร"]]) {
      const file = path.join(ls.base, purpose + ".txt"); fs.writeFileSync(file, body);
      await cli("notice-activate", (await cli("notice-draft", purpose, file)).id);
    }
    const emails = { n: 0 }; const fresh = (tag) => `${tag}-${++emails.n}-${crypto.randomBytes(3).toString("hex")}@example.test`;
    const lastCode = () => sent.at(-1).body.match(/\d{6}/)[0];
    const row = async (email) => (await owner.query("SELECT e.*,(SELECT array_agg(purpose||':'||status ORDER BY seq) FROM waitlist_consents WHERE entry_id=e.id) AS consents FROM waitlist_entries e WHERE contact_value=$1", [email])).rows[0];

    const newPage = async (viewport, label) => {
      const ctx = await browser.newContext({ viewport, locale: "th-TH", timezoneId: "Asia/Bangkok", acceptDownloads: true });
      await ctx.route("https://challenges.cloudflare.com/**", (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: WIDGET }));
      const page = await ctx.newPage(); currentPage = page;
      const errors = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
      const posts = []; page.on("request", (r) => { if (r.method() === "POST" && r.url().includes("/api/public/waitlist")) posts.push(r.url()); });
      return { ctx, page, errors, posts, label };
    };
    const fill = async (page, { name, email, province, trade, marketing = false }) => {
      await page.fill("#f-name", name); await page.fill("#f-contact", email);
      if (province) await page.selectOption("#f-province", province); if (trade) await page.selectOption("#f-trade", trade);
      await page.check("#f-consent"); if (marketing) await page.check("input[name=consent_marketing]");
    };
    const registerFully = async (page, data, { wrongFirst = false } = {}) => {
      await fill(page, data);
      await page.click("#join-submit");
      await page.locator("#proof-step").waitFor({ state: "visible" });
      if (wrongFirst) { await page.fill("#f-code", "000000"); await page.click("#join-submit"); await page.locator("#join-error").waitFor({ state: "visible" }); }
      await page.fill("#f-code", lastCode()); await page.click("#join-submit");
      await page.locator("#join-done").waitFor({ state: "visible" });
    };

    // ===== 1. collection OFF: nothing can be submitted and the page says so
    {
      const t = await newPage({ width: 1440, height: 900 }, "desktop");
      await t.page.goto(origin + "/?login"); await t.page.locator("h1").waitFor();
      await t.page.waitForFunction(() => document.querySelector("#lp-status").dataset.state);
      check("closed: status says not open", /ยังไม่เปิดรับลงทะเบียน/.test(await t.page.locator("#lp-status").innerText()) && (await t.page.locator("#lp-status").getAttribute("data-state")) === "closed");
      await t.page.check("input[value=TECHNICIAN]", { force: true });
      check("closed: form is shown disabled and cannot be submitted", await t.page.evaluate(() => document.querySelector("#join-fields").disabled) && await t.page.locator("#join-submit").isDisabled());
      check("closed: no registration request was sent", t.posts.length === 0);
      await t.ctx.close();
    }
    await cli("collection", "on", "--confirm-founder-approval", "D-SYNTHETIC-BROWSER");

    // ===== 2. desktop journey for every visitor type
    const desktop = await newPage({ width: 1440, height: 900 }, "desktop");
    const { page } = desktop;
    await page.goto(origin + "/?utm_source=line&utm_medium=social&utm_campaign=launch&v=B");
    await page.locator("h1").waitFor();
    await page.waitForFunction(() => document.querySelector("#lp-status").dataset.state === "open");
    check("open: status says registration is open", /เปิดรับลงทะเบียนล่วงหน้า/.test(await page.locator("#lp-status").innerText()));
    check("served by the edge itself with a strict CSP and no inline script", /script-src 'self' https:\/\/challenges\.cloudflare\.com/.test((await page.request.get(origin + "/")).headers()["content-security-policy"]));
    check("no provider directory, no founding counts, no reviews anywhere on the page", !(await page.locator("body").innerText()).match(/ยืนยันแล้วโดยการตรวจสอบจริง|รีวิว \d|ช่างในเครือข่าย|Founding/));
    await page.screenshot({ path: path.join(evidence, "prereg-desktop-top.png"), fullPage: true });

    const kinds = [
      ["TECHNICIAN", "ช่างอิสระ", "ชื่อที่ใช้เรียก", "ช่างสังเคราะห์ หนึ่ง"], ["BUSINESS", "เจ้าของกิจการบริการ", "ชื่อร้านหรือธุรกิจ", "ร้านสังเคราะห์เซอร์วิส"],
      ["CONSUMER", "ลูกค้าทั่วไป", "ชื่อที่ใช้เรียก", "คุณสังเคราะห์"], ["CORPORATE_CUSTOMER", "ลูกค้าองค์กร", "ชื่อองค์กร", "บริษัท สังเคราะห์ จำกัด"],
    ];
    const titles = new Set(); const stored = {};
    for (const [kind, label, nameLabel, nameValue] of kinds) {
      await page.check(`input[value=${kind}]`, { force: true });
      const title = await page.locator("#segment-title").innerText(); titles.add(title);
      check(`${kind}: tailored panel, form label and picked chip`, (await page.locator("#l-name").innerText()) === nameLabel && (await page.locator("#join-picked-label").innerText()) === label && (await page.locator("#segment-benefits li").count()) === 3);
      if (kind === "TECHNICIAN") await page.screenshot({ path: path.join(evidence, "prereg-desktop-segment.png"), fullPage: true });
      const email = fresh(kind.toLowerCase()); stored[kind] = email;
      await registerFully(page, { name: nameValue, email, province: "10", trade: "aircon", marketing: kind === "TECHNICIAN" }, { wrongFirst: kind === "TECHNICIAN" });
      const e = await row(email);
      check(`${kind}: persisted exactly what was entered (kind, name, Bangkok, service code, e-mail, utm attribution)`, e && e.kind === kind && e.display_name === nameValue && e.province === "กรุงเทพมหานคร" && e.trade === "aircon" && e.source.utm_source === "line" && e.source.utm_campaign === "launch" && e.source.variant === "B" && e.contact_kind === "EMAIL");
      check(`${kind}: consent recorded (processing${kind === "TECHNICIAN" ? " + marketing" : " only"})`, e.consents.join() === (kind === "TECHNICIAN" ? "WAITLIST_PROCESSING:GRANTED,WAITLIST_MARKETING:GRANTED" : "WAITLIST_PROCESSING:GRANTED"));
      check(`${kind}: confirmation shows next steps, manage code and referral link`, /ลงทะเบียนเรียบร้อยแล้ว/.test(await page.locator("#done-title").innerText()) && (await page.locator("#manage-code").innerText()).length >= 20 && /\/join\.html\?ref=[A-Z0-9]{8}$/.test(await page.locator("#ref-link").innerText()) && (await page.locator(".lp-next li").count()) === 3);
      if (kind === "TECHNICIAN") { stored.manage = await page.locator("#manage-code").innerText(); stored.ref = e.ref_code; await page.screenshot({ path: path.join(evidence, "prereg-desktop-done.png") }); }
      await page.goto(origin + "/?utm_source=line&utm_medium=social&utm_campaign=launch&v=B"); await page.waitForFunction(() => document.querySelector("#lp-status").dataset.state === "open");
    }
    check("each visitor type sees its own value proposition", titles.size === 4);
    const html = await page.content();
    check("OTP codes were sent by the e-mail gateway only, never exposed to the page", sent.length === 4 && !sent.some((s) => html.includes(s.body.match(/[0-9]{6}/)[0])));
    check("every OTP request carried a verified human-check token", verified.length >= 4 && verified.every((v) => v.startsWith("synthetic-ok-")) && new Set(verified).size === verified.length);

    // ===== 3. validation, human verification, duplicates, referral
    await page.goto(origin + "/?type=customer&ref=" + stored.ref); await page.waitForFunction(() => document.querySelector("#lp-status").dataset.state === "open");
    check("?type= preselects the visitor type", (await page.locator("#join-picked-label").innerText()) === "ลูกค้าทั่วไป");
    const before = desktop.posts.length;
    await page.click("#join-submit");
    check("empty form: field errors shown, first invalid field focused, nothing sent", (await page.locator("#e-name").isVisible()) && (await page.locator("#e-contact").isVisible()) && (await page.locator("#e-consent").isVisible()) && await page.evaluate(() => document.activeElement.id) === "f-name" && desktop.posts.length === before);
    await page.fill("#f-name", "คุณทดสอบ"); await page.fill("#f-contact", "not-an-email"); await page.click("#join-submit");
    check("invalid e-mail refused in the page (no request)", /รูปแบบอีเมลไม่ถูกต้อง/.test(await page.locator("#e-contact").innerText()) && desktop.posts.length === before);
    await page.fill("#f-contact", fresh("ref")); await page.click("#join-submit");
    check("missing consent refused in the page (no request)", (await page.locator("#e-consent").isVisible()) && desktop.posts.length === before);
    const refEmail = fresh("ref"); await page.fill("#f-contact", refEmail);
    await page.check("#f-consent"); await page.click("#join-submit"); await page.locator("#proof-step").waitFor({ state: "visible" });
    await page.fill("#f-code", lastCode()); await page.click("#join-submit"); await page.locator("#join-done").waitFor({ state: "visible" });
    const referred = await owner.query("SELECT r.ref_code FROM waitlist_entries e JOIN waitlist_entries r ON r.id=e.referred_by WHERE e.contact_value=$1", [refEmail]);
    check("referral attribution: the entry is linked to the referrer's code", referred.rows[0]?.ref_code === stored.ref);

    await page.goto(origin + "/?type=technician"); await page.waitForFunction(() => document.querySelector("#lp-status").dataset.state === "open");
    await fill(page, { name: "ซ้ำ ทดสอบ", email: stored.TECHNICIAN });
    await page.click("#join-submit"); await page.locator("#proof-step").waitFor({ state: "visible" });
    await page.fill("#f-code", lastCode()); await page.click("#join-submit"); await page.locator("#join-done").waitFor({ state: "visible" });
    check("duplicate e-mail: told it is already registered, no second row, original data kept", /ลงทะเบียนไว้แล้ว/.test(await page.locator("#done-title").innerText()) && (await owner.query("SELECT count(*)::int n FROM waitlist_entries WHERE contact_value=$1", [stored.TECHNICIAN])).rows[0].n === 1 && (await row(stored.TECHNICIAN)).display_name === "ช่างสังเคราะห์ หนึ่ง" && !(await page.locator("#manage-code").isVisible()));
    const raw = (body) => fetch(origin + "/api/public/waitlist", { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, data: await r.json() }));
    const base = { kind: "CONSUMER", name: "ตรงๆ", contact: fresh("direct"), consent_processing: true, notice_version: (await owner.query("SELECT version FROM privacy_notices WHERE purpose='WAITLIST_PROCESSING' AND status='ACTIVE'")).rows[0].version };
    check("server refuses a request without a human-check token, with a bad token, and with a province or service outside the central lists", (await raw(base)).data.error === "HUMAN_CHECK_REQUIRED" && (await raw({ ...base, turnstile_token: "synthetic-bad-token-0001" })).data.error === "HUMAN_CHECK_FAILED" && (await raw({ ...base, turnstile_token: "synthetic-ok-x-1234567890", province: "Atlantis" })).data.error === "INVALID_WAITLIST_ENTRY" && (await raw({ ...base, turnstile_token: "synthetic-ok-y-1234567890", trade: "Free text trade" })).data.error === "INVALID_WAITLIST_ENTRY");

    // ===== 4. data-subject controls (export, withdraw marketing, delete) through the page and the verified ledger
    await page.goto(origin + "/#privacy-rights"); await page.waitForFunction(() => document.querySelector("#lp-status").dataset.state === "open");
    await page.fill("#f-manage", stored.manage);
    const [download] = await Promise.all([page.waitForEvent("download"), page.click("[data-action=export]")]);
    const exported = JSON.parse(fs.readFileSync(await download.path(), "utf8"));
    check("export downloads the subject's own data", exported.entry.name === "ช่างสังเคราะห์ หนึ่ง" && exported.entry.ref_code === stored.ref);
    await page.click("[data-action=withdraw_marketing]"); await page.waitForFunction(() => /ถอนการรับข่าวสารแล้ว/.test(document.querySelector("#manage-result").textContent));
    check("marketing withdrawal persisted with ledger evidence", (await row(stored.TECHNICIAN)).consents.at(-1) === "WAITLIST_MARKETING:WITHDRAWN" && (await owner.query("SELECT count(*)::int n FROM n0_verified_ledger WHERE op='mk_withdraw'")).rows[0].n === 1);
    await page.click("[data-action=delete]"); await page.click("#delete-no");
    check("delete needs confirmation and can be cancelled", (await row(stored.TECHNICIAN)).display_name !== null);
    await page.click("[data-action=delete]"); await page.click("#delete-yes"); await page.waitForFunction(() => /ลบข้อมูลของคุณแล้ว/.test(document.querySelector("#manage-result").textContent));
    const gone = (await owner.query("SELECT display_name,contact_value,erased_at FROM waitlist_entries WHERE ref_code=$1", [stored.ref])).rows[0];
    check("deletion erased the personal data and recorded the ledger entry", gone.display_name === null && gone.contact_value === null && gone.erased_at && (await owner.query("SELECT count(*)::int n FROM n0_verified_ledger WHERE op='erase'")).rows[0].n === 1);

    // ===== 5. admin list / filters / status / export over the same data
    const list = await cli("list", "--kind", "BUSINESS", "--province", "10", "--trade", "aircon", "--source", "line");
    check("admin list filters by kind, province, service and source and prints no name or contact", list.count === 1 && list.rows[0].trade_label && !JSON.stringify(list).match(/example\.test|สังเคราะห์/));
    await currentPage.context().close();

    // ===== 6. mobile journey, accessibility, contrast, overflow
    const mobile = await newPage({ width: 390, height: 844 }, "mobile");
    await mobile.page.goto(origin + "/?login"); await mobile.page.waitForFunction(() => document.querySelector("#lp-status").dataset.state === "open");
    await mobile.page.screenshot({ path: path.join(evidence, "prereg-mobile-top.png"), fullPage: true });
    const overflow = () => mobile.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    check("mobile: no horizontal overflow on first load", !(await overflow()));
    await mobile.page.check("input[value=CORPORATE_CUSTOMER]", { force: true });
    const email = fresh("mobile");
    await mobile.page.screenshot({ path: path.join(evidence, "prereg-mobile-segment.png"), fullPage: true });
    await registerFully(mobile.page, { name: "บริษัท มือถือ จำกัด", email, province: "50", trade: "electrical" });
    check("mobile: full corporate registration works (Chiang Mai, electrical)", (await row(email)).province === "เชียงใหม่" && (await row(email)).kind === "CORPORATE_CUSTOMER");
    await mobile.page.screenshot({ path: path.join(evidence, "prereg-mobile-done.png"), fullPage: true });
    check("mobile: no horizontal overflow after registration", !(await overflow()));
    const small = await mobile.page.evaluate(() => [...document.querySelectorAll("button,a.btn,input:not([type=hidden]):not(.seg-input):not([type=checkbox]),select")].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 40).map((e) => e.outerHTML.slice(0, 60)));
    check("mobile: every visible control is at least 40px tall", small.length === 0, small.join(" | "));
    for (const [label, t] of [["mobile", mobile], ["desktop", await newPage({ width: 1440, height: 900 }, "desktop2")]]) {
      await t.page.goto(origin + "/?type=business"); await t.page.waitForFunction(() => document.querySelector("#lp-status").dataset.state === "open");
      const audit = await auditPage(t.page);
      check(`${label}: structural + contrast audit (${audit.checked} texts)`, audit.out.length === 0, audit.out.join(" | "));
      check(`${label}: no page errors`, t.errors.length === 0, t.errors.join("; "));
    }
    check("mobile page has no console or page errors", mobile.errors.length === 0, mobile.errors.join("; "));
    fs.writeFileSync(path.join(evidence, "prereg-result.json"), JSON.stringify({ checks: passed, note: "Synthetic data only; local e-mail gateway and Turnstile verification stand-ins; no external service contacted." }, null, 2));
    console.log(`SYS-03 pre-registration browser journey PASS (${passed} checks)`);
  } catch (e) {
    if (currentPage) await currentPage.screenshot({ path: path.join(failures, "prereg-failure.png"), fullPage: true }).catch(() => {});
    throw e;
  } finally {
    wa.setLedger(null);
    await browser.close().catch(() => {});
    for (const s of servers) await new Promise((r) => s.close(r));
    await db.pool.end().catch(() => {}); await owner.end().catch(() => {});
    await dropDb(n0).catch(() => {});
  }
}
run().catch((e) => { console.error(e); process.exit(1); });
