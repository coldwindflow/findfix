"use strict";
// FINDFIX-MP-001 browser journey on a real PostgreSQL TEST database with SYNTHETIC providers (network and directory switches are opened on that database only):
// anonymous discovery (search, region, verified, category), provider profile, closed-gate behaviour, consumer sign-up, request, quotation comparison, selection, award acceptance,
// scheduling into the provider's calendar with source MARKETPLACE, privacy and tenant isolation probes, genuine review summary. Evidence: docs/evidence/ui-001/mp001/.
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
const { seedMarketplace, PASSWORD, NET } = require("./lib/mp-fixture");

const WIDTHS = [320, 360, 390, 430, 768, 1024, 1440];
const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
async function run() {
  process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
  const origin = config().origin, dir = path.resolve(process.env.FF_EVIDENCE_DIR || "docs/evidence/ui-001/mp001");
  fs.mkdirSync(dir, { recursive: true });
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const browser = await chromium.launch({ headless: true });
  const errors = [], audit = [];
  const req = (m, p, b, s, hdr = {}) => h.request(m, p, b, s, { "Idempotency-Key": crypto.randomUUID(), ...hdr });
  const ok = async (m, p, b, s, st = 201, hdr = {}) => { const r = await req(m, p, b, s, hdr); assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(r.data)}`); return r.data; };
  const open = async (viewport, name) => {
    const ctx = await browser.newContext({ viewport, locale: "th-TH", timezoneId: "Asia/Bangkok" });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
    page.on("console", (m) => m.type() === "error" && !/status of (40[0-4]|409|410|429)|Failed to load resource: net::/.test(m.text()) && errors.push(`${name}: ${m.text()}`));
    return page;
  };
  const shot = async (page, name) => {
    const vp = page.viewportSize(), height = await page.evaluate(() => Math.min(document.documentElement.scrollHeight, 2600));
    if (height > vp.height) await page.setViewportSize({ width: vp.width, height });
    await page.waitForTimeout(250); await page.screenshot({ path: path.join(dir, name) }); await page.setViewportSize(vp);
  };
  const a11y = async (page, label) => { await page.waitForTimeout(400); const r = await auditPage(page); audit.push({ page: label, issues: r.out.length }); assert.deepEqual(r.out, [], `accessibility issues on ${label}`); };
  const widths = async (page, label) => {
    const vp = page.viewportSize();
    for (const width of WIDTHS) { await page.setViewportSize({ width, height: 844 }); await page.waitForTimeout(100); const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })); assert.ok(o.sw <= o.cw + 1, `${label}: overflow at ${width}px`); }
    await page.setViewportSize(vp);
  };
  let step = "setup";
  try {
    await admin.query("DELETE FROM auth_limits");
    const fx = await seedMarketplace({ req: (m, p, b, s, hdr) => req(m, p, b, s, hdr), admin, tag: "mp" });
    const P = Object.fromEntries(fx.providers.map((p) => [p.key, p]));
    const names = fx.providers.filter((p) => p.publish !== false).map((p) => p.name);

    // ------------------------------------------------------------ anonymous discovery
    step = "discovery";
    const m = await open({ width: 390, height: 844 }, "mobile");
    await m.goto(origin + "/marketplace.html");
    await m.locator(".mp-card").first().waitFor();
    assert.equal(await m.locator(".mp-card").count(), 4, "four published providers; the unpublished draft is not listed");
    const text = await m.locator("#main").innerText();
    for (const n of names) assert.ok(text.includes(n), n);
    assert.ok(!text.includes("ร่างที่ยังไม่เผยแพร่"), "unpublished provider is not exposed");
    assert.ok(!text.includes("0800000000"), "no contact details on cards");
    assert.equal(await m.locator(".mp-verified").count(), 3, "verified badge only for the three manually verified providers");
    assert.equal(await m.locator(".mp-norating").count(), 4, "no invented ratings: nobody has reviews yet");
    await m.locator(".mp-cat").first().waitFor();
    assert.ok(await m.locator(".mp-cat.ff-cat-card > img.ff-cat-card__artwork").count() >= 3, "category artwork is the card itself");
    await m.locator(".ff-hero--marketplace-discovery > img.ff-visual-hero__artwork").evaluate(img => img.decode());
    await m.locator(".mp-cat img").first().evaluate(img => img.decode());
    assert.equal(await m.locator(".ff-hero--marketplace-discovery img").getAttribute("alt"), "");
    // FF-APP-UI-CORRECTION-002: the live heading is inside the artwork card, not stacked above a separate image.
    assert.equal(await m.locator(".ff-hero--marketplace-discovery > .ff-visual-hero__content h1").count(), 1);
    await a11y(m, "marketplace home"); await widths(m, "marketplace home"); await shot(m, "home-mobile.png");
    await m.getByLabel("ค้นหาบริการหรือบอกปัญหา").fill("ไม่พบผู้ให้บริการสังเคราะห์");
    await m.getByText("ไม่พบผู้ให้บริการ", { exact: true }).waitFor();
    await m.locator(".mp-list .visual-state").evaluate(img => img.decode());
    await shot(m, "no-results-mobile.png");
    await m.getByLabel("ค้นหาบริการหรือบอกปัญหา").fill("ประปา"); await m.waitForFunction(() => document.querySelectorAll(".mp-card").length === 1);
    await m.getByLabel("ค้นหาบริการหรือบอกปัญหา").fill("");
    await m.waitForFunction(() => document.querySelectorAll(".mp-card").length === 4);
    await m.getByLabel("พื้นที่ให้บริการ").selectOption("samut-prakan"); await m.waitForFunction(() => document.querySelectorAll(".mp-card").length === 1);
    await m.getByLabel("พื้นที่ให้บริการ").selectOption(""); await m.waitForFunction(() => document.querySelectorAll(".mp-card").length === 4);
    await m.getByRole("button", { name: "เฉพาะที่ตรวจสอบแล้ว" }).click(); await m.waitForFunction(() => document.querySelectorAll(".mp-card").length === 3);
    await m.getByRole("button", { name: "เฉพาะที่ตรวจสอบแล้ว" }).click(); await m.waitForFunction(() => document.querySelectorAll(".mp-card").length === 4);
    await m.getByRole("button", { name: /ไฟฟ้าในบ้าน/ }).click(); assert.equal(await m.locator(".mp-card").count(), 1);
    await m.getByRole("button", { name: /ไฟฟ้าในบ้าน/ }).click();

    // ------------------------------------------------------------ provider profile
    step = "provider profile";
    await m.locator(`.mp-card[data-provider="${P.p1.slug}"]`).getByRole("button", { name: "ดูโปรไฟล์" }).click();
    await m.locator(".mp-pv").waitFor();
    assert.ok(await m.locator(".mp-pv .mp-verified").count() === 1);
    await m.getByRole("tab", { name: /ผลงาน/ }).click();
    const img = m.locator(".mp-photos img").first(); await img.waitFor();
    await m.waitForFunction(() => { const i = document.querySelector(".mp-photos img"); return i && i.complete && i.naturalWidth > 0; });
    await shot(m, "provider-work-mobile.png");
    await m.getByRole("tab", { name: /รีวิว/ }).click(); await m.getByText("ยังไม่มีรีวิว").first().waitFor();
    await m.getByRole("tab", { name: /รายละเอียด/ }).click(); await m.getByText("ใบรับรองช่างแอร์ (ตรวจแล้ว)").waitFor();
    await a11y(m, "provider profile"); await widths(m, "provider profile"); await shot(m, "provider-about-mobile.png");
    const detail = JSON.stringify((await h.request("GET", `/api/public/providers/${P.p1.slug}`)).data), list = JSON.stringify((await h.request("GET", "/api/public/providers")).data);
    for (const secret of ["0800000000", P.p1.id, P.p1.tenant.id, "owner_user_id", "contact_phone", "mp-p1@example.test"]) { assert.ok(!detail.includes(secret) && !list.includes(secret), `public projection leaks ${secret}`); }
    assert.equal((await h.request("GET", `/api/public/providers/${P.p5.slug}`)).status, 404, "unpublished profile is not retrievable");
    // an unverified provider can be viewed but offers no request button (it is not eligible to quote)
    await m.goto(origin + `/marketplace.html#/p/${P.p4.slug}`); await m.reload(); await m.locator('[data-unverified="true"]').waitFor();
    assert.equal(await m.getByRole("button", { name: "ขอใบเสนอราคา" }).count(), 0);
    assert.equal(await m.locator(".mp-pv .mp-verified").count(), 0, "no verification badge without manual review");
    // desktop layout
    const d = await open({ width: 1440, height: 900 }, "desktop");
    await d.goto(origin + "/marketplace.html"); await d.locator(".mp-card").first().waitFor();
    await a11y(d, "marketplace home desktop"); await shot(d, "home-desktop.png");
    await d.close();

    // ------------------------------------------------------------ release gates stay authoritative
    step = "closed gates";
    await admin.query("UPDATE platform_settings SET value='false' WHERE key='public_directory_active'");
    await m.goto(origin + "/marketplace.html#/"); await m.reload(); await m.locator('[data-marketplace="closed"]').waitFor();
    assert.equal(await m.locator(".mp-card").count(), 0);
    assert.equal(await m.locator(".ff-hero--marketplace-discovery img").count(), 0, "closed directory does not present discovery artwork");
    await shot(m, "closed-mobile.png");
    await admin.query("UPDATE platform_settings SET value='true' WHERE key='public_directory_active'");

    // ------------------------------------------------------------ consumer: sign up, request, compare, choose
    step = "consumer request";
    await m.goto(origin + "/marketplace.html#/account"); await m.reload();
    await m.getByRole("button", { name: "สมัครใช้งาน" }).click();
    await m.getByLabel("ชื่อ", { exact: true }).fill("ลูกค้าสังเคราะห์");
    await m.getByLabel("อีเมล").fill("mp-consumer@example.test");
    await m.getByLabel(/^รหัสผ่าน/).fill(PASSWORD);
    await m.getByRole("button", { name: "สร้างบัญชีผู้ใช้บริการ" }).click();
    await m.getByRole("heading", { name: "บัญชีของฉัน" }).waitFor(); await m.getByText("ลูกค้าสังเคราะห์").waitFor();
    await m.goto(origin + `/marketplace.html#/p/${P.p1.slug}`); await m.reload();
    await m.getByRole("button", { name: "ขอใบเสนอราคา" }).click();
    await m.getByLabel("ต้องการให้ทำอะไร").waitFor();
    assert.match(await m.locator(".mp-from").innerText(), /สมชายแอร์เซอร์วิส/);
    await m.getByLabel("หมวดบริการ").selectOption({ label: "ล้างและซ่อมแอร์" });
    await m.getByLabel("ต้องการให้ทำอะไร").fill("ล้างแอร์ 2 เครื่อง");
    await m.getByLabel("พื้นที่").selectOption("bangkok");
    await m.getByLabel("เบอร์โทร").fill("0811112222");
    await m.getByLabel("ที่อยู่ให้บริการ").fill("99 ถนนสมมติ กรุงเทพ");
    await a11y(m, "request form"); await widths(m, "request form"); await shot(m, "request-mobile.png");
    await m.getByRole("button", { name: "ส่งคำขอ" }).click();
    await m.getByRole("heading", { name: "ล้างแอร์ 2 เครื่อง" }).waitFor();
    const requestId = new URL(m.url()).hash.split("/").pop();
    await m.getByRole("heading", { name: "ใบเสนอราคา (0)" }).waitFor();
    // eligible providers quote through the existing provider API (not through this UI)
    const q1 = await ok("POST", `/api/network/requests/${requestId}/quotations`, { price_satang: 80000, duration_min: 90, notes: "รวมตรวจน้ำยา" }, P.p1.session, 201);
    const q2 = await ok("POST", `/api/network/requests/${requestId}/quotations`, { price_satang: 70000, duration_min: 120 }, P.p2.session, 201, NET);
    await m.reload();
    await m.getByRole("heading", { name: "ใบเสนอราคา (2)" }).waitFor();
    assert.equal(await m.locator(".mp-quote").count(), 2);
    assert.match(await m.locator(".mp-quote", { hasText: "ทีมช่างโปรแอร์" }).innerText(), /ราคาต่ำสุด/);
    assert.match(await m.locator(".mp-quote", { hasText: "สมชายแอร์เซอร์วิส" }).innerText(), /ใช้เวลาสั้นที่สุด/);
    assert.equal(await m.locator(".mp-quote .mp-verified").count(), 2, "both quoting providers are manually verified (only they are eligible to quote)");
    await a11y(m, "quotation comparison"); await widths(m, "quotation comparison"); await shot(m, "compare-mobile.png");
    await m.locator(".mp-quote", { hasText: "สมชายแอร์เซอร์วิส" }).getByRole("button", { name: "เลือกรายนี้" }).click();
    await m.getByRole("dialog").getByRole("button", { name: "ยืนยันเลือกรายนี้" }).click();
    await m.getByRole("heading", { name: "งานที่เลือกแล้ว" }).waitFor();
    await m.getByText("รอผู้ให้บริการตอบรับ").first().waitFor();
    await a11y(m, "engagement"); await shot(m, "engagement-mobile.png");
    const eng = (await admin.query("SELECT e.id,e.original_channel,e.receiving_channel,e.price_satang,a.id AS award_id,a.provider_id FROM engagements e JOIN engagement_awards a ON a.id=e.current_award_id WHERE e.request_id=$1", [requestId])).rows[0];
    assert.deepEqual([eng.original_channel, eng.receiving_channel, eng.price_satang, eng.provider_id], ["MARKETPLACE", "MARKETPLACE", 80000, P.p1.id], "selection awards the chosen provider at the quoted price, attributed to MARKETPLACE");

    // ------------------------------------------------------------ award acceptance and scheduling in the provider's own calendar
    step = "award and schedule";
    const awards = await ok("GET", "/api/network/awards", undefined, P.p1.session, 200);
    const awardId = awards.find((a) => a.engagement_id === eng.id).id;
    assert.equal(awardId, eng.award_id);
    await ok("POST", `/api/network/awards/${awardId}/respond`, { accept: true }, P.p1.session, 201);
    const tech = (await ok("GET", "/api/technicians", undefined, P.p1.session, 200))[0];
    const body = { service_id: P.p1.tenant.service.id, date: day(3), minute: 600, technician_id: tech.id };
    assert.equal((await req("POST", `/api/network/awards/${awardId}/schedule`, body, P.p1.session)).data.error, "CHANNEL_INACTIVE", "the tenant's own Marketplace channel switch is still closed");
    await admin.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'MARKETPLACE',true,'synthetic test configuration')", [P.p1.tenant.id]);
    const sched = await ok("POST", `/api/network/awards/${awardId}/schedule`, body, P.p1.session, 201);
    assert.equal(sched.source, "MARKETPLACE", "the booking is recorded as MARKETPLACE, never OWN");
    const job = (await admin.query("SELECT source,engagement_id FROM jobs WHERE id=$1", [sched.job_id])).rows[0];
    assert.deepEqual([job.source, job.engagement_id], ["MARKETPLACE", eng.id]);
    const lineage = (await admin.query("SELECT original_channel,receiving_channel FROM job_lineage WHERE job_id=$1", [sched.job_id])).rows[0];
    assert.deepEqual([lineage.original_channel, lineage.receiving_channel], ["MARKETPLACE", "MARKETPLACE"], "acquisition provenance preserved");
    await m.reload(); await m.getByText("ผู้ให้บริการนัดหมายแล้ว").first().waitFor();

    // ------------------------------------------------------------ tenant-configurable service publication and INSTANT booking through the real UI
    step = "instant booking"; const P1 = P.p1;
    const octx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "th-TH", timezoneId: "Asia/Bangkok" });
    await octx.addCookies([{ name: "ff_session", value: P1.tenant.owner.cookie.split("=")[1], url: origin, httpOnly: true, sameSite: "Strict" }]);
    const op = await octx.newPage();
    op.on("pageerror", (e) => errors.push("owner: " + e.message));
    await op.goto(origin + "/?login"); await op.locator(".app-shell").waitFor();
    await require("./lib/nav").go(op, "บริการและราคา");
    await op.getByRole("tab", { name: "Marketplace" }).click();
    await op.getByText("บริการไม่ถูกเผยแพร่โดยอัตโนมัติ").or(op.getByText("บริการที่เผยแพร่จะแสดงต่อลูกค้า")).first().waitFor();
    assert.equal(await op.locator("[data-marketplace-open]").getAttribute("data-marketplace-open"), "true", "the tenant channel switch was opened for this synthetic provider");
    assert.equal((await (await h.request("GET", `/api/public/providers/${P1.slug}/services`)).data.services).length, 0, "private by default: nothing published yet");
    await op.getByLabel("รูปแบบการรับงาน").selectOption({ label: "ทั้งสองแบบ" });
    await op.getByLabel("หมวดบริการ").selectOption({ label: "ล้างและซ่อมแอร์" });
    await op.getByLabel("ข้อความแนะนำ (ไม่บังคับ)").fill("ล้างแอร์ผนังทุกยี่ห้อ");
    await op.getByLabel("เผยแพร่บน Marketplace").check();
    await op.getByRole("button", { name: "บันทึก", exact: true }).click();
    await op.getByText("บันทึกการตั้งค่า Marketplace แล้ว").waitFor();
    await a11y(op, "marketplace service settings"); await shot(op, "owner-marketplace-settings-desktop.png");
    await octx.close();
    const published = (await h.request("GET", `/api/public/providers/${P1.slug}/services`)).data.services;
    assert.deepEqual([published.length, published[0].mode, published[0].instant_available], [1, "BOTH", true]);
    await m.goto(origin + `/marketplace.html#/p/${P1.slug}`); await m.reload();
    await m.locator(".mp-offer").waitFor();
    assert.match(await m.locator(".mp-offer").innerText(), /ล้างแอร์ผนังทุกยี่ห้อ/);
    await a11y(m, "provider services"); await shot(m, "provider-services-mobile.png");
    await m.locator(".mp-offer").getByRole("button", { name: "จองทันที" }).click();
    await m.getByRole("heading", { name: "จองบริการ" }).waitFor();
    await m.locator(".date-chip").nth(2).click();
    await m.locator(".slot-grid .slot").first().waitFor();
    await m.locator(".slot-grid .slot").first().click();
    await m.getByLabel("เบอร์โทร").fill("0811113333");
    await m.getByLabel("ที่อยู่ให้บริการ").fill("12 ถนนสมมติ นนทบุรี");
    await a11y(m, "instant booking"); await widths(m, "instant booking"); await shot(m, "instant-booking-mobile.png");
    await m.getByRole("button", { name: "ยืนยันการจอง" }).click();
    await m.getByRole("heading", { name: "งานที่เลือกแล้ว" }).waitFor();
    await m.getByText("ผู้ให้บริการนัดหมายแล้ว").first().waitFor();
    await shot(m, "instant-booked-mobile.png");
    const instant = (await admin.query("SELECT j.source,e.original_channel,e.origin_evidence->>'via' AS via FROM jobs j JOIN engagements e ON e.id=j.engagement_id WHERE e.origin_evidence->>'via'='instant_booking'")).rows;
    assert.deepEqual(instant, [{ source: "MARKETPLACE", original_channel: "MARKETPLACE", via: "instant_booking" }], "the instant booking is attributed to MARKETPLACE");
    assert.equal((await admin.query("SELECT count(*)::int n FROM jobs WHERE source='OWN'")).rows[0].n, 0, "no Marketplace booking was recorded as OWN");
    // favourites through the UI
    await m.goto(origin + "/marketplace.html#/"); await m.reload(); await m.locator(".mp-card").first().waitFor();
    await m.locator(`.mp-card[data-provider="${P1.slug}"] .mp-fav`).click();
    await m.getByText("เพิ่มในรายการโปรดแล้ว").waitFor();
    await m.goto(origin + "/marketplace.html#/account"); await m.reload();
    await m.locator(`.mp-card[data-provider="${P1.slug}"]`).waitFor();
    await shot(m, "account-favorites-mobile.png");

    // ------------------------------------------------------------ privacy and tenant isolation
    step = "isolation";
    const other = await ok("POST", "/api/network/register", { email: "mp-other@example.test", password: PASSWORD, name: "ลูกค้ารายอื่น", role: "consumer" }, undefined, 201);
    const O = { cookie: (await req("POST", "/api/network/login", { email: "mp-other@example.test", password: PASSWORD })).cookie, csrf: other.csrf_token };
    assert.deepEqual((await ok("GET", "/api/consumer/requests", undefined, O, 200, NET)), [], "another consumer sees none of these requests");
    assert.equal((await req("GET", `/api/consumer/engagements/${eng.id}`, undefined, O, NET)).status, 404);
    assert.equal((await req("GET", `/api/consumer/requests/${requestId}/quotes`, undefined, O, NET)).status, 404);
    assert.ok([403, 404].includes((await req("GET", `/api/network/awards/${awardId}/contact`, undefined, P.p2.session, NET)).status), "a non-selected provider cannot read the customer's contact");
    assert.ok([403, 404].includes((await req("POST", `/api/network/awards/${awardId}/respond`, { accept: true }, P.p2.session, NET)).status), "a non-awarded provider cannot act on the award");
    assert.equal((await req("GET", "/api/consumer/requests", undefined, undefined, {})).status, 401, "consumer routes need a network session");

    // ------------------------------------------------------------ genuine review summary (fact set by the database owner on the synthetic database)
    step = "reviews";
    const consumerId = (await admin.query("SELECT id FROM users WHERE email='mp-consumer@example.test'")).rows[0].id;
    await admin.query("UPDATE engagements SET status='COMPLETED',completed_at=now() WHERE id=$1", [eng.id]);
    await admin.query("INSERT INTO reviews(engagement_id,author_user_id,rating,body,status) VALUES($1,$2,5,'บริการดี (synthetic)','PUBLISHED')", [eng.id, consumerId]);
    await m.goto(origin + "/marketplace.html#/"); await m.reload(); await m.locator(".mp-card").first().waitFor();
    assert.match(await m.locator(`.mp-card[data-provider="${P.p1.slug}"]`).innerText(), /★ 5\.0\s*\(1 รีวิว\)/);
    assert.equal(await m.locator(".mp-norating").count(), 3, "providers without reviews still show no rating");
    await a11y(m, "marketplace with review"); await shot(m, "home-with-review-mobile.png");

    assert.deepEqual(errors, [], "no console or page errors");
    fs.writeFileSync(path.join(dir, "mp001-journey.json"), JSON.stringify({ generated_for: "FINDFIX-MP-001", note: "synthetic database; automated checks only", audits: audit }, null, 2));
    console.log(`MP-001 browser journey PASS (${audit.length} audits, ${WIDTHS.length} widths on discovery, profile, request and comparison)`);
  } catch (e) {
    console.error("MP-001 browser journey FAILED at step:", step);
    console.error(e.stack || e);
    process.exitCode = 1;
  } finally {
    await browser.close(); await admin.end(); await h.close();
  }
}
withTestDatabase(run).catch((e) => { console.error(e); process.exitCode = 1; });
