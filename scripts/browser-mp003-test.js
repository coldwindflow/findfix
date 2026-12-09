"use strict";
// FINDFIX-MP-003 browser journey on a real PostgreSQL TEST database with SYNTHETIC providers (switches are opened on that database only): service comparison, structured TARGETED and OPEN
// quotation requests with dynamic service questions, instant booking, the customer's own bookings/tracking/documents/warranty/claims inside the Marketplace (existing customer views through the
// bridge), review submission and published review text, favourites, privacy probes. Evidence: docs/evidence/ui-001/mp003/.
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

const WIDTHS = [320, 390, 768, 1024, 1440];
async function run() {
  process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
  const origin = config().origin, dir = path.resolve(process.env.FF_EVIDENCE_DIR || "docs/evidence/ui-001/mp003");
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
  const a11y = async (page, label) => { await page.waitForTimeout(400); const r = await auditPage(page); audit.push({ page: label, issues: r.out.length }); assert.deepEqual(r.out, [], `accessibility issues on ${label}: ${JSON.stringify(r.out).slice(0, 600)}`); };
  const widths = async (page, label) => {
    const vp = page.viewportSize();
    for (const width of WIDTHS) { await page.setViewportSize({ width, height: 844 }); await page.waitForTimeout(100); const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })); assert.ok(o.sw <= o.cw + 1, `${label}: horizontal overflow at ${width}px (${o.sw} > ${o.cw})`); }
    await page.setViewportSize(vp);
  };
  let step = "setup", cur = null;
  try {
    await admin.query("DELETE FROM auth_limits");
    const fx = await seedMarketplace({ req: (m, p, b, s, hdr) => req(m, p, b, s, hdr), admin, tag: "m3", second: true });
    const P = Object.fromEntries(fx.providers.map((p) => [p.key, p]));
    const cat = fx.categories.aircon;
    const g1 = (await admin.query("INSERT INTO service_comparison_groups(code,name,description,category_id) VALUES('wall-clean-1','ล้างแอร์ผนัง 1 เครื่อง','ล้างแอร์ติดผนังทั่วไป คิดราคาต่อเครื่อง',$1) RETURNING id", [cat])).rows[0].id;
    for (const k of ["p1", "p6"]) await admin.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'MARKETPLACE',true,'synthetic test configuration')", [P[k].tenant.id]);
    const attrs = [
      { key: "unit_size", label: "ขนาดเครื่อง", kind: "SELECT", required: true, options: ["ไม่เกิน 12,000 BTU", "12,001–24,000 BTU", "มากกว่า 24,000 BTU"] },
      { key: "units", label: "จำนวนเครื่อง", kind: "NUMBER", required: true, unit: "เครื่อง", min: 1, max: 10 },
      { key: "high_place", label: "ติดตั้งในที่สูง ต้องใช้บันไดพิเศษ", kind: "BOOLEAN" },
    ];
    const put = (p, svc, body) => ok("PUT", `/api/marketplace/services/${svc.id}`, body, p.tenant.owner, 200);
    await put(P.p1, P.p1.tenant.service, { mode: "BOTH", published: true, category_id: cat, headline: "ล้างแอร์ผนังทุกยี่ห้อ พร้อมตรวจน้ำยา", price_kind: "FIXED", comparison_group: g1, attributes: attrs });
    await put(P.p6, P.p6.tenant.service, { mode: "BOTH", published: true, category_id: cat, headline: "ล้างแอร์ผนัง ราคาประหยัด", price_kind: "STARTING", comparison_group: g1, attributes: [attrs[0], attrs[1]] });
    await admin.query("INSERT INTO warranty_policies(tenant_id,service_id,period_days,coverage) VALUES($1,$2,90,'รับประกันงานล้าง 90 วัน กรณีน้ำหยดหลังล้าง')", [P.p1.tenant.id, P.p1.tenant.service.id]);
    const svcId = (slug) => h.request("GET", `/api/public/providers/${slug}/services`).then((r) => r.data.services[0].id);

    // ------------------------------------------------------------ owner: the service form is edited through the real Business app
    step = "owner editor";
    const octx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "th-TH", timezoneId: "Asia/Bangkok" });
    await octx.addCookies([{ name: "ff_session", value: P.p1.tenant.owner.cookie.split("=")[1], url: origin, httpOnly: true, sameSite: "Strict" }]);
    const op = await octx.newPage();
    op.on("pageerror", (e) => errors.push("owner: " + e.message));
    await op.goto(origin + "/?login"); await op.locator(".app-shell").waitFor();
    await require("./lib/nav").go(op, "บริการและราคา");
    await op.getByRole("tab", { name: "Marketplace" }).click();
    await op.getByText("ช่องทาง Marketplace เปิดสำหรับกิจการนี้").waitFor();
    assert.equal(await op.locator(".mk-attr").count(), 3, "the three published questions are loaded for editing");
    await op.getByRole("button", { name: "＋ เพิ่มคำถาม" }).click();
    await op.getByLabel("คำถามที่ 4").fill("อาการหรือหมายเหตุหน้างาน");
    await a11y(op, "owner marketplace form editor"); await shot(op, "owner-service-form-desktop.png");
    await op.getByRole("button", { name: "บันทึก", exact: true }).click();
    await op.getByText("บันทึกการตั้งค่า Marketplace แล้ว").waitFor();
    assert.equal((await h.request("GET", `/api/public/providers/${P.p1.slug}/services`)).data.services[0].attributes.length, 4, "the new question is published with the service");
    await octx.close();

    // ------------------------------------------------------------ discovery + comparison
    step = "home and comparison";
    const m = await open({ width: 390, height: 844 }, "mobile"); cur = m;
    await m.goto(origin + "/marketplace.html");
    await m.locator(".mp-card").first().waitFor();
    await m.locator('[data-group="wall-clean-1"]').waitFor();
    assert.equal(await m.locator(".mp-bottom a").count(), 5);
    await m.getByLabel("ค้นหาบริการหรือบอกปัญหา").fill("แอร์"); await m.waitForFunction(() => document.querySelectorAll(".mp-card").length >= 2);
    await a11y(m, "marketplace home with comparison and results"); await widths(m, "marketplace home"); await shot(m, "home-results-mobile.png");
    await m.locator('[data-group="wall-clean-1"]').click();
    await m.locator(".mp-cmp-card").first().waitFor();
    assert.equal(await m.locator(".mp-cmp-card").count(), 2);
    const cmpText = await m.locator("#main").innerText();
    assert.match(cmpText, /฿600/); assert.match(cmpText, /เริ่มต้น ฿450/); assert.match(cmpText, /ราคาคงที่/); assert.match(cmpText, /ผู้ให้บริการยังไม่ระบุ/); assert.match(cmpText, /รับประกันงานล้าง 90 วัน/);
    assert.ok(!cmpText.includes("ราคาคงที่ต่ำสุดในกลุ่ม"), "a lowest-price badge needs at least two fixed prices");
    await a11y(m, "service comparison"); await widths(m, "service comparison"); await shot(m, "service-comparison-mobile.png");
    const wide = await open({ width: 1440, height: 900 }, "desktop");
    await wide.goto(origin + "/marketplace.html#/compare/wall-clean-1"); await wide.reload(); await wide.locator(".mp-cmp-card").first().waitFor();
    await a11y(wide, "service comparison desktop"); await shot(wide, "service-comparison-desktop.png");

    // ------------------------------------------------------------ provider profile (services in all modes)
    step = "provider profile";
    await m.goto(origin + `/marketplace.html#/p/${P.p1.slug}`); await m.reload();
    await m.locator(".mp-offer").waitFor();
    assert.match(await m.locator(".mp-offer").first().innerText(), /ราคาคงที่|฿600/);
    await a11y(m, "provider profile with services"); await shot(m, "provider-profile-mobile.png");

    // ------------------------------------------------------------ customer sign-up, targeted request
    step = "targeted request";
    await m.goto(origin + "/marketplace.html#/account"); await m.reload();
    await m.getByRole("button", { name: "สมัครใช้งาน" }).click();
    await m.getByLabel("ชื่อ", { exact: true }).fill("ลูกค้าสังเคราะห์");
    await m.getByLabel("อีเมล").fill("m3-consumer@example.test");
    await m.getByLabel(/^รหัสผ่าน/).fill(PASSWORD);
    await m.getByRole("button", { name: "สร้างบัญชีผู้ใช้บริการ" }).click();
    await m.getByRole("heading", { name: "บัญชีของฉัน" }).waitFor(); await m.getByText("ลูกค้าสังเคราะห์").waitFor();
    await m.goto(origin + `/marketplace.html#/p/${P.p1.slug}`); await m.reload();
    await m.locator(".mp-offer").getByRole("button", { name: "ขอใบเสนอราคา" }).click();
    await m.getByRole("heading", { name: "ขอใบเสนอราคา" }).waitFor();
    await m.getByLabel("ขนาดเครื่อง *").selectOption("12,001–24,000 BTU");
    await m.getByLabel(/^จำนวนเครื่อง/).fill("2");
    await m.getByLabel("ติดตั้งในที่สูง ต้องใช้บันไดพิเศษ").check();
    await m.getByLabel(/^อาการหรือหมายเหตุหน้างาน/).fill("เครื่องอยู่ชั้น 2");
    await m.getByLabel("ชื่อผู้ติดต่อ").waitFor();
    await m.getByLabel("เบอร์โทร").fill("0811110000"); await m.getByLabel("ที่อยู่ให้บริการ").fill("12 ถนนสมมติ นนทบุรี");
    assert.equal(await m.locator('input[name="mode"]:checked').getAttribute("value"), "TARGETED_REQUEST", "the safer default: only this provider");
    await a11y(m, "targeted quotation request"); await widths(m, "targeted request"); await shot(m, "targeted-quotation-mobile.png");
    await m.getByRole("button", { name: "ส่งคำขอ", exact: true }).click();
    await m.locator("[data-requirements]").waitFor();
    assert.match(await m.locator("#main").innerText(), /ส่งถึงร้านเดียว/);
    assert.match(await m.locator("[data-requirements]").innerText(), /12,001–24,000 BTU[\s\S]*2 เครื่อง/);
    await shot(m, "targeted-request-detail-mobile.png");
    const mine = (await admin.query("SELECT id,request_mode,target_provider_id FROM service_requests")).rows;
    assert.deepEqual(mine.map((r) => [r.request_mode, r.target_provider_id]), [["TARGETED_REQUEST", P.p1.id]]);
    const targetedId = mine[0].id;
    assert.ok((await ok("GET", "/api/network/requests", undefined, P.p1.tenant.owner, 200)).some((r) => r.id === targetedId), "the selected provider sees it");
    assert.ok(!(await ok("GET", "/api/network/requests", undefined, P.p2.session, 200, NET)).some((r) => r.id === targetedId), "another eligible provider does not");
    await ok("POST", `/api/network/requests/${targetedId}/quotations`, { price_satang: 120000, duration_min: 120, notes: "รวมค่าบันไดพิเศษ" }, P.p1.tenant.owner);

    // ------------------------------------------------------------ open request from the comparison
    step = "open request";
    await m.goto(origin + "/marketplace.html#/compare/wall-clean-1"); await m.reload(); await m.locator(".mp-cmp-card").first().waitFor();
    await m.locator(`.mp-cmp-card[data-provider="${P.p6.slug}"]`).getByRole("button", { name: "ขอใบเสนอราคา" }).click();
    await m.getByRole("heading", { name: "ขอใบเสนอราคา" }).waitFor();
    await m.getByLabel("เปิดให้ทุกร้านที่ตรงเงื่อนไข").check();
    await m.getByLabel("ขนาดเครื่อง *").selectOption("ไม่เกิน 12,000 BTU");
    await m.getByLabel(/^จำนวนเครื่อง/).fill("1");
    await m.getByLabel("เบอร์โทร").fill("0811110000"); await m.getByLabel("ที่อยู่ให้บริการ").fill("12 ถนนสมมติ นนทบุรี");
    await a11y(m, "open quotation request"); await shot(m, "open-quotation-mobile.png");
    await m.getByRole("button", { name: "ส่งคำขอ", exact: true }).click();
    await m.locator("[data-requirements]").waitFor();
    assert.deepEqual((await admin.query("SELECT request_mode,target_provider_id FROM service_requests WHERE request_mode='OPEN_REQUEST'")).rows, [{ request_mode: "OPEN_REQUEST", target_provider_id: null }]);

    // ------------------------------------------------------------ choose the targeted quotation
    step = "choose quotation";
    await m.goto(origin + `/marketplace.html#/requests/${targetedId}`); await m.reload();
    await m.locator(".mp-quote").waitFor();
    await m.getByRole("button", { name: "เลือกรายนี้" }).click();
    await m.getByRole("button", { name: "ยืนยันเลือกรายนี้" }).click();
    await m.getByRole("heading", { name: "งานที่เลือกแล้ว" }).waitFor();

    // ------------------------------------------------------------ instant booking and confirmation
    step = "instant booking";
    await m.goto(origin + `/marketplace.html#/p/${P.p1.slug}`); await m.reload();
    await m.locator(".mp-offer").getByRole("button", { name: "จองทันที" }).click();
    await m.getByRole("heading", { name: "จองบริการ" }).waitFor();
    await m.locator(".date-chip").nth(2).click();
    await m.locator(".slot-grid .slot").first().waitFor(); await m.locator(".slot-grid .slot").first().click();
    // the business's required questions apply to instant booking too (answered here, validated again on the server)
    await m.getByLabel(/ขนาดเครื่อง/).selectOption("12,001–24,000 BTU"); await m.getByLabel(/จำนวนเครื่อง/).fill("1");
    await m.getByLabel("เบอร์โทร").fill("0811113333"); await m.getByLabel("ที่อยู่ให้บริการ").fill("12 ถนนสมมติ นนทบุรี");
    await a11y(m, "instant booking"); await shot(m, "instant-booking-mobile.png");
    await m.getByRole("button", { name: "ยืนยันการจอง" }).click();
    await m.getByRole("heading", { name: "งานที่เลือกแล้ว" }).waitFor(); await m.getByText("ผู้ให้บริการนัดหมายแล้ว").first().waitFor();
    await a11y(m, "booking confirmation"); await shot(m, "booking-confirmation-mobile.png");
    const instant = (await admin.query("SELECT j.id,j.source,e.id AS engagement FROM jobs j JOIN engagements e ON e.id=j.engagement_id WHERE e.origin_evidence->>'via'='instant_booking'")).rows;
    assert.deepEqual(instant.map((r) => r.source), ["MARKETPLACE"]);
    const snap = (await admin.query("SELECT booking_requirements r FROM jobs WHERE id=$1", [instant[0].id])).rows[0].r;
    assert.deepEqual(snap.lines[0].attributes.filter((a) => ["unit_size", "units"].includes(a.key)).map((a) => a.value), ["12,001–24,000 BTU", 1], "the answers are stored with the job");
    assert.equal((await admin.query("SELECT count(*)::int n FROM jobs WHERE source='OWN'")).rows[0].n, 0);

    // ------------------------------------------------------------ my work: the existing customer views inside the Marketplace
    step = "my work";
    await m.goto(origin + "/marketplace.html#/mine"); await m.reload();
    await m.locator(`[data-mine="${P.p1.slug}"]`).waitFor();
    assert.equal(await m.locator("[data-mine]").count(), 1, "only the provider this customer booked");
    await a11y(m, "my work providers"); await shot(m, "my-work-providers-mobile.png");
    await m.locator(`[data-mine="${P.p1.slug}"]`).click();
    await m.getByRole("tab", { name: "การจอง" }).waitFor();
    await m.locator("[data-embed]").first().waitFor();
    await m.getByRole("tab", { name: "การจอง" }).click();
    await m.locator("[data-embed] [data-job], [data-embed] .job-row, [data-embed] tr, [data-embed] .bk-card").first().waitFor();
    assert.match(await m.locator("#main").innerText(), /ล้างแอร์/);
    await a11y(m, "my bookings"); await widths(m, "my bookings"); await shot(m, "my-bookings-mobile.png");
    await m.locator("[data-embed] button", { hasText: /ดู|รายละเอียด/ }).first().click();
    await m.locator("dialog[open]").waitFor();
    await shot(m, "job-detail-mobile.png");
    // secure tracking link of this very job, opened as an anonymous visitor
    const ticket = await m.evaluate(async (id) => (await (await fetch(`/api/jobs/${id}/ticket`, { credentials: "same-origin" })).json()), instant[0].id);
    assert.ok(ticket.tracking_url, "the customer has a tracking link for the Marketplace job");
    await m.keyboard.press("Escape");
    const tp = await open({ width: 390, height: 844 }, "tracking");
    await tp.goto(ticket.tracking_url); await tp.locator("main, #app").first().waitFor(); await tp.waitForTimeout(800);
    assert.ok(!(await tp.locator("body").innerText()).includes("0811113333"), "no contact data on the public tracking page");
    await a11y(tp, "public tracking"); await shot(tp, "tracking-mobile.png");
    for (const [name, file] of [["เอกสาร", "documents-mobile.png"], ["ประกันและหลังการขาย", "warranty-mobile.png"], ["เคลม", "claims-mobile.png"], ["การแจ้งเตือน", "notifications-mobile.png"], ["จองอีกครั้ง", "repeat-booking-mobile.png"]]) {
      await m.getByRole("tab", { name }).click(); await m.locator("[data-embed]").last().waitFor(); await m.waitForTimeout(400);
      await a11y(m, `my work: ${name}`); await shot(m, file);
    }
    // another customer (and an anonymous visitor) cannot open this customer's work
    const c2 = await req("POST", "/api/network/register", { email: "m3-stranger@example.test", password: PASSWORD, name: "คนอื่น", role: "consumer" });
    assert.equal((await req("POST", "/api/consumer/bridge", { provider_slug: P.p1.slug }, { cookie: c2.cookie, csrf: c2.data.csrf_token }, NET)).status, 404, "a signed-in stranger cannot bridge into this customer's provider");
    const anon = await open({ width: 390, height: 844 }, "anon");
    await anon.goto(origin + `/marketplace.html#/mine/${P.p1.slug}`); await anon.getByRole("heading", { name: "งานของฉัน" }).waitFor();
    assert.equal(await anon.locator("[data-embed]").count(), 0, "no booking data without signing in");

    // ------------------------------------------------------------ reviews
    step = "reviews";
    await admin.query("UPDATE jobs SET state='ACCEPTED' WHERE id=$1", [instant[0].id]); // fixture: lifecycle transitions are covered by the workflow tests
    const award = (await admin.query("SELECT id FROM engagement_awards WHERE engagement_id=$1", [instant[0].engagement])).rows[0].id;
    await ok("POST", `/api/network/awards/${award}/progress`, { status: "COMPLETED" }, P.p1.tenant.owner, 201);
    await m.goto(origin + `/marketplace.html#/e/${instant[0].engagement}`); await m.reload();
    await m.getByRole("heading", { name: "รีวิวงานนี้" }).waitFor();
    await m.getByLabel("คะแนน").selectOption("5");
    await m.getByLabel(/^ข้อความรีวิว/).fill("ช่างมาตรงเวลา ล้างสะอาด อธิบายชัดเจน");
    await m.getByLabel(/^ชื่อที่แสดงต่อสาธารณะ/).fill("คุณ ส.");
    await m.getByLabel(/อนุญาตให้แสดงข้อความรีวิว/).check();
    await a11y(m, "review form"); await shot(m, "review-form-mobile.png");
    await m.getByRole("button", { name: "ส่งรีวิว" }).click();
    await m.getByText("ขอบคุณสำหรับรีวิว").waitFor();
    const rv = (await admin.query("SELECT id,status,display_alias,text_public FROM reviews")).rows[0];
    assert.deepEqual([rv.status, rv.display_alias, rv.text_public], ["PENDING_MODERATION", "คุณ ส.", true]);
    await m.goto(origin + `/marketplace.html#/p/${P.p1.slug}`); await m.reload(); await m.getByRole("tab", { name: "รีวิว" }).click();
    assert.ok(!(await m.locator("#main").innerText()).includes("ช่างมาตรงเวลา"), "nothing is public before moderation");
    await ok("POST", `/api/platform/network/reviews/${rv.id}/moderate`, { status: "PUBLISHED", note: "ตรวจแล้วเป็นรีวิวจริงของงานที่เสร็จสิ้น" }, fx.moderator, 201);
    await m.reload(); await m.getByRole("tab", { name: "รีวิว" }).click();
    assert.ok(!(await m.locator("#main").innerText()).includes("ช่างมาตรงเวลา"), "approved, but the Founder switch for review text is still closed");
    await admin.query("UPDATE platform_settings SET value='true' WHERE key='review_text_public_active'");
    await m.reload(); await m.getByRole("tab", { name: "รีวิว" }).click();
    await m.locator(".mp-review").waitFor();
    const reviewText = await m.locator("#main").innerText();
    assert.match(reviewText, /ช่างมาตรงเวลา ล้างสะอาด/); assert.match(reviewText, /คุณ ส\./);
    assert.ok(!reviewText.includes("m3-consumer") && !reviewText.includes("ลูกค้าสังเคราะห์") && !reviewText.includes("0811"), "no identity or contact data in a public review");
    await a11y(m, "published review"); await shot(m, "reviews-mobile.png");

    // ------------------------------------------------------------ favourites
    step = "favourites";
    await m.goto(origin + "/marketplace.html#/"); await m.reload(); await m.locator(".mp-card").first().waitFor();
    await m.locator(`.mp-card[data-provider="${P.p1.slug}"] .mp-fav`).click(); await m.getByText("เพิ่มในรายการโปรดแล้ว").waitFor();
    await m.goto(origin + "/marketplace.html#/account"); await m.reload(); await m.locator(`.mp-card[data-provider="${P.p1.slug}"]`).waitFor();
    await a11y(m, "account with favourites"); await shot(m, "favorites-mobile.png");

    assert.deepEqual(errors, [], "no console or page errors");
    fs.writeFileSync(path.join(dir, "mp003-journey.json"), JSON.stringify({ generated_for: "FINDFIX-MP-003", note: "synthetic database; automated checks only", audits: audit }, null, 2));
    console.log(`MP-003 browser journey PASS (${audit.length} audits, ${WIDTHS.length} widths on key screens)`);
  } catch (e) {
    console.error("MP-003 browser journey FAILED at step:", step);
    console.error(e.stack || e);
    try { console.error("PAGE:", (await cur.locator("body").innerText()).slice(0, 900)); } catch { /* page not available */ }
    process.exitCode = 1;
  } finally {
    await browser.close(); await admin.end(); await h.close();
  }
}
withTestDatabase(run).catch((e) => { console.error(e); process.exitCode = 1; });
