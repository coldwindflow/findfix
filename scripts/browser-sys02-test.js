"use strict";
// SYS-02 Business Settings in a real browser, desktop and phone: six sections, profile saved and reloaded, contextual help, service
// areas chosen manually, on-device location with permission granted or denied, booking settings wording,
// branches with guidance, readable history, data download; a dispatcher has no settings menu. Screenshots: FF_EVIDENCE_DIR.
// Run: node --env-file=.env scripts/browser-sys02-test.js
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const ROOT = path.resolve(__dirname, "..");
const { chromium } = require(path.join(ROOT, "node_modules/@playwright/test"));
const { config } = require(path.join(ROOT, "server/config"));
const { database } = require(path.join(ROOT, "server/db"));
const { createApp } = require(path.join(ROOT, "server/app"));
const { go } = require(path.join(ROOT, "scripts/lib/nav.js"));
const out = process.env.FF_EVIDENCE_DIR || fs.mkdtempSync(path.join(require("node:os").tmpdir(), "ff-sys02-"));
fs.mkdirSync(out, { recursive: true });
const results = [];
const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${d ? " (" + d + ")" : ""}`); };
(async () => {
  const local = config();
  const db = database(local.databaseUrl);
  const port = local.port + 44, origin = `http://127.0.0.1:${port}`;
  const server = createApp(db, { ...local, port, origin }).listen(port, "127.0.0.1");
  const api = async (method, p, body, cookie, csrf) => {
    const r = await fetch(origin + "/api" + p, { method, headers: { "Content-Type": "application/json", Origin: origin, "Idempotency-Key": crypto.randomUUID(), ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { "X-CSRF-Token": csrf } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => ({})), cookie: (r.headers.get("set-cookie") || "").split(";")[0] };
  };
  const tag = crypto.randomBytes(3).toString("hex"), PW = "Synthetic-password-123";
  const browser = await chromium.launch();
  const accounts = {};
  try {
    for (const [label, viewport] of [["desktop", { width: 1366, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
      const email = `s2-${label}-${tag}@example.test`;
      const reg = await api("POST", "/register", { email, password: PW, name: "เจ้าของร้าน", tenant_name: "ร้านแอร์บ้านสุข" });
      if (reg.status !== 201) throw new Error("register " + JSON.stringify(reg.data));
      accounts[label] = { email, reg };
      await api("POST", "/branches", { name: "สาขาบางกรวย", address: "5 หมู่ 1 อ.บางกรวย จ.นนทบุรี" }, reg.cookie, reg.data.csrf_token);
      const disp = await api("POST", "/invitations", { email: `s2d-${label}-${tag}@example.test`, role: "dispatcher" }, reg.cookie, reg.data.csrf_token);
      const ctx = await browser.newContext({ viewport, deviceScaleFactor: label === "phone" ? 2 : 1, locale: "th-TH", acceptDownloads: true });
      // HQ location conditions: count every geolocation call and record every request the page makes.
      await ctx.addInitScript(() => {
        window.__geo = { get: 0, watch: 0 };
        const g = navigator.geolocation;
        if (g) {
          const get = g.getCurrentPosition.bind(g), watch = g.watchPosition.bind(g);
          g.getCurrentPosition = (...a) => { window.__geo.get++; return get(...a); };
          g.watchPosition = (...a) => { window.__geo.watch++; return watch(...a); };
        }
      });
      const pg = await ctx.newPage();
      const requests = [];
      pg.on("request", (r) => requests.push({ url: r.url(), body: r.postData() || "" }));
      const errors = []; pg.on("pageerror", (e) => errors.push(e.message)); pg.on("console", (m) => { if (m.type() === "error" && !/status of 401 /.test(m.text())) errors.push(m.text()); });
      const overflow = () => pg.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      const tab = async (name) => { await pg.getByRole("tab", { name }).click(); await pg.waitForTimeout(400); };
      await pg.goto(origin + "/?login");
      await pg.getByLabel("อีเมล").fill(email); await pg.getByLabel("รหัสผ่าน").fill(PW);
      await pg.locator(".au-form").getByRole("button", { name: "เข้าสู่ระบบ" }).click();
      await pg.waitForSelector("nav");
      await go(pg, "ตั้งค่ากิจการ");
      await pg.waitForSelector(".settings-page form");
      const tabs = await pg.getByRole("tab").allInnerTexts();
      check(`${label}: seven sections in the agreed order (PX-V2 adds ข้อมูลเอกสาร)`, tabs.join("|") === "ข้อมูลกิจการ|ข้อมูลเอกสาร|พื้นที่ให้บริการ|การรับจองและจัดคิว|สาขา|ประวัติการเปลี่ยนแปลง|จัดการข้อมูล", tabs.join("|"));
      // 1. profile
      const form = pg.locator(".settings-page form").first();
      await form.getByLabel("ชื่อกิจการ").fill("ร้านแอร์บ้านสุข ปากเกร็ด");
      await form.locator("[name=address_line]").fill("99/1 ถนนติวานนท์");
      await form.locator("select[name=province_code]").selectOption("12");
      await form.locator("select[name=district_code]").selectOption("1206");
      await form.locator("select[name=subdistrict_code]").selectOption("120601");
      check(`${label}: postcode filled from the sub-district`, (await form.locator("[name=postcode]").inputValue()) === "11120");
      await form.locator("[name=phone]").fill("000-000-0001"); await form.locator("[name=email]").fill(`shop-${label}@example.test`);
      await form.locator("[name=pub_phone]").check();
      await form.locator("details.set-more > summary").click(); // PX-V2: time zone and location under "เขตเวลาและตำแหน่งที่ตั้ง"
      check(`${label}: time zone defaults to Bangkok (UTC+7)`, (await form.locator("select[name=timezone]").inputValue()) === "Asia/Bangkok" && (await form.locator("select[name=timezone] option:checked").innerText()).includes("กรุงเทพฯ (UTC+7)"));
      await form.locator(".tz-picker input[type=search]").fill("tokyo");
      check(`${label}: time zone list is searchable`, (await form.locator("select[name=timezone] option").count()) >= 1 && (await form.locator("select[name=timezone] option").first().innerText()).includes("โตเกียว"));
      await form.locator(".tz-picker input[type=search]").fill("");
      await form.locator("select[name=timezone]").selectOption("Asia/Bangkok");
      // contextual help
      const helpBtn = form.locator(".help-btn").first();
      await helpBtn.click();
      const pop = form.locator(".help-pop:not([hidden])");
      check(`${label}: help opens with an explanation, Esc closes`, (await pop.count()) === 1 && (await pop.innerText()).length > 10 && (await helpBtn.getAttribute("aria-expanded")) === "true");
      await pg.screenshot({ path: path.join(out, `sys02-help-${label}.png`) });
      await helpBtn.press("Escape");
      check(`${label}: help closed`, (await form.locator(".help-pop:not([hidden])").count()) === 0);
      await form.getByRole("button", { name: "บันทึกข้อมูลกิจการ" }).click();
      await pg.waitForFunction(() => /บันทึกข้อมูลกิจการแล้ว/.test(document.querySelector("#toast")?.textContent || ""));
      await pg.screenshot({ path: path.join(out, `sys02-profile-${label}.png`), fullPage: true });
      await pg.reload(); await pg.waitForSelector("nav"); await go(pg, "ตั้งค่ากิจการ"); await pg.waitForSelector(".settings-page form");
      const f2 = pg.locator(".settings-page form").first();
      await pg.waitForFunction(() => document.querySelector(".settings-page select[name=subdistrict_code]")?.value === "120601");
      check(`${label}: profile saved and reloaded`, (await f2.getByLabel("ชื่อกิจการ").inputValue()) === "ร้านแอร์บ้านสุข ปากเกร็ด" && (await f2.locator("select[name=district_code]").inputValue()) === "1206" && (await f2.locator("[name=pub_phone]").isChecked()));
      // 1b. PX-V2 document identity: the issuer name and office are saved in "ข้อมูลเอกสาร" (same record), the address comes from 1.
      await tab("ข้อมูลเอกสาร");
      const doc = pg.locator("[data-doc-issuer] form");
      await doc.waitFor();
      check(`${label}: branch number hidden for head office`, !(await doc.locator("[name=branch_code]").isVisible()));
      check(`${label}: document address comes from the business details`, (await pg.locator(".doc-inherit").innerText()).includes("99/1 ถนนติวานนท์"));
      await doc.locator("[name=legal_name]").fill("บริษัท บ้านสุข จำกัด");
      await doc.getByRole("button", { name: "บันทึกข้อมูลผู้ออกเอกสาร" }).click();
      await pg.waitForFunction(() => /บันทึกข้อมูลผู้ออกเอกสารแล้ว/.test(document.querySelector("#toast")?.textContent || ""));
      check(`${label}: issuer saved without touching the business details`, (await api("GET", "/business-profile", undefined, accounts[label].reg.cookie, accounts[label].reg.data.csrf_token)).data.legal_name === "บริษัท บ้านสุข จำกัด");
      // 2. areas: suggestions from saved addresses, manual add, and independent on-device location
      await tab("พื้นที่ให้บริการ");
      await pg.waitForSelector("[data-suggest]");
      const sugg = await pg.locator("[data-suggest]").allInnerTexts();
      check(`${label}: suggestions from business and branch addresses (nothing added yet)`, sugg.some((x) => x.includes("ปากเกร็ด") && x.includes("จากที่อยู่กิจการ")) && sugg.some((x) => x.includes("บางกรวย")) && (await pg.locator("[data-area]").count()) === 0, sugg.join(" | "));
      await pg.locator('[data-suggest="1206"]').getByRole("button", { name: "เพิ่มพื้นที่นี้" }).click();
      await pg.waitForSelector('[data-area="1206"]');
      const manual = pg.locator(".area-manual");
      await manual.locator("select[name=province_code]").selectOption("10");
      await manual.locator("select[name=district_code]").selectOption("1035");
      await manual.getByRole("button", { name: "เพิ่มพื้นที่" }).click();
      await pg.waitForSelector('[data-area="1035"]');
      check(`${label}: areas listed by province with names, no internal codes shown`, (await pg.locator("[data-area]").count()) === 2 && (await pg.locator('[data-area="1206"]').innerText()).includes("อำเภอปากเกร็ด") && (await pg.locator('[data-area="1035"]').innerText()).includes("เขตจอมทอง") && !/undefined|null/.test(await pg.locator(".settings-page").innerText()) && !/D1206|D1035|priority|ละติจูด/.test(await pg.locator(".settings-page").innerText()));
      await pg.locator('[data-area="1035"] input[type=checkbox]').uncheck();
      await pg.locator("details.area-removed > summary").click(); // PX-V2: removed areas fold under their count
      await pg.waitForSelector('[data-area="1035"].is-off');
      check(`${label}: an area can be switched off`, (await pg.locator('[data-area="1035"]').innerText()).includes("ปิดอยู่"));
      await pg.screenshot({ path: path.join(out, `sys02-areas-${label}.png`), fullPage: true });
      const readAreas = () => api("GET", "/service-areas", undefined, reg.cookie, reg.data.csrf_token);
      const beforeAreas = JSON.stringify((await readAreas()).data);
      await tab("ข้อมูลกิจการ");
      await ctx.grantPermissions(["geolocation"], { origin });
      await ctx.setGeolocation({ latitude: 13.9121, longitude: 100.4983, accuracy: 24 });
      check(`${label}: no location request before the button is pressed`, (await pg.evaluate(() => window.__geo)).get === 0);
      const sentBefore = requests.length;
      const more = pg.locator(".settings-page details.set-more"); if (!(await more.evaluate((d) => d.open))) await more.locator("summary").click();
      const locate = pg.getByRole("button", { name: "ใช้ตำแหน่งปัจจุบัน", exact: true });
      const status = pg.locator(".area-locate [role=status]");
      await locate.click();
      await pg.waitForFunction(() => /คลาดเคลื่อนประมาณ 24 เมตร/.test(document.querySelector(".area-locate [role=status]")?.textContent || ""));
      const address = pg.locator(".settings-page select[name=district_code]");
      check(`${label}: location shows accuracy and requests manual confirmation without changing the selected district`, (await status.innerText()).includes("ยืนยันเขตและจังหวัดด้วยตนเอง") && (await address.inputValue()) === "1206");
      const geo = await pg.evaluate(() => window.__geo);
      const after = requests.slice(sentBefore);
      check(`${label}: one location request on the button press, no background tracking`, geo.get === 1 && geo.watch === 0, JSON.stringify(geo));
      check(`${label}: coordinates never leave the device (no request carries them, nothing sent elsewhere)`, after.every((r) => r.url.startsWith(origin) && !/13\.91|100\.49|latitude|longitude/.test(r.url + r.body)));
      check(`${label}: GPS leaves stored service areas unchanged`, JSON.stringify((await readAreas()).data) === beforeAreas);
      await ctx.clearPermissions();
      await pg.evaluate(() => { navigator.geolocation.getCurrentPosition = (ok, fail) => fail({ code: 1 }); });
      await locate.click();
      check(`${label}: permission denied is explained; manual choice stays available`, (await status.innerText()).includes("ไม่ได้รับอนุญาต") && (await address.isEnabled()));
      // 3. booking
      await tab("การรับจองและจัดคิว");
      const book = await pg.locator(".settings-page").innerText();
      const effects = await pg.locator(".settings-page .switches").evaluate((n) => n.textContent); // PX-V2: what each switch affects sits behind its "?"
      check(`${label}: booking switches say which channels they affect`, /มีผลกับ: หน้าร้านออนไลน์ · แอปลูกค้า · Marketplace/.test(effects) && /งานด่วนทุกช่องทาง รวมงานที่เจ้าหน้าที่สร้าง/.test(effects));
      // SYS02-PX-CLOSURE FIX 04: the booking tab summarises start interval and travel time; they are edited on the one scheduling page.
      await pg.getByRole("button", { name: "แก้ไขเวลาทำงาน" }).click();
      await pg.getByRole("heading", { name: "เวลาทำงานและการรับจอง", level: 1 }).waitFor();
      const stepHelp = pg.locator("#main form .help-btn").first();
      await stepHelp.click();
      check(`${label}: start-time help text`, (await pg.locator("#main .help-pop:not([hidden])").first().innerText()).includes("09:00, 09:30, 10:00"));
      await pg.locator("[name=buffer_min]").fill("45");
      await pg.getByRole("button", { name: "บันทึกการจัดคิว" }).click();
      await pg.waitForFunction(() => /บันทึกการจัดคิวแล้ว/.test(document.querySelector("#toast")?.textContent || ""));
      await pg.screenshot({ path: path.join(out, `sys02-booking-${label}.png`), fullPage: true });
      await go(pg, "ตั้งค่ากิจการ");
      // 4. branches
      await tab("สาขา");
      check(`${label}: branch form says what is required and what it is used for`, (await pg.locator(".settings-page").innerText()).includes("ชื่อสาขา (จำเป็น)") && (await pg.locator(".settings-page .help-btn").count()) >= 2);
      await pg.screenshot({ path: path.join(out, `sys02-branches-${label}.png`), fullPage: true });
      // 5. history
      await tab("ประวัติการเปลี่ยนแปลง");
      const hist = await pg.locator(".audit-list").innerText();
      check(`${label}: history in Thai with actor, role and before/after`, hist.includes("บันทึกข้อมูลกิจการ") && hist.includes("โดย เจ้าของร้าน (เจ้าของกิจการ)") && hist.includes("ชื่อกิจการ: ร้านแอร์บ้านสุข → ร้านแอร์บ้านสุข ปากเกร็ด") && hist.includes("เปลี่ยนพื้นที่ให้บริการ"));
      check(`${label}: no raw action codes or secrets in history`, !/business\.profile_saved|service_area\.updated|password|token/i.test(hist));
      await pg.screenshot({ path: path.join(out, `sys02-history-${label}.png`), fullPage: true });
      // 6. data
      await tab("จัดการข้อมูล");
      const [download] = await Promise.all([pg.waitForEvent("download"), pg.getByRole("button", { name: "ดาวน์โหลดสำเนาข้อมูลกิจการ" }).click()]);
      const file = await download.path();
      const copy = JSON.parse(fs.readFileSync(file, "utf8"));
      check(`${label}: download is this business's JSON copy`, copy.tenant_id === reg.data.tenant_id && copy.business_profile?.district_code === "1206" && /\.json$/.test(download.suggestedFilename()));
      check(`${label}: wording does not promise a restore`, (await pg.locator(".settings-page").innerText()).includes("ยังไม่มีขั้นตอนนำไฟล์กลับเข้าระบบ"));
      await pg.screenshot({ path: path.join(out, `sys02-data-${label}.png`), fullPage: true });
      check(`${label}: no horizontal overflow`, !(await overflow()));
      check(`${label}: no page or console errors`, errors.length === 0, errors.join("; "));
      await ctx.close();
      // dispatcher: no settings menu, API refused
      const acc = await api("POST", "/invitations/accept", { token: new URL(disp.data.invitation_url).hash.slice(8), name: "ผู้จัดงาน", password: PW });
      const denied = await api("GET", "/business-profile", undefined, acc.cookie);
      check(`${label}: dispatcher cannot open business settings`, denied.status === 403 && (await api("GET", "/export", undefined, acc.cookie)).status === 403);
    }
    // HQ R1 fixes (desktop account, whose profile holds ปากเกร็ด 1206 / 120601 from the run above).
    const { email, reg } = accounts.desktop;
    const signIn = async (ctx) => {
      const pg = await ctx.newPage();
      await pg.goto(origin + "/?login"); await pg.getByLabel("อีเมล").fill(email); await pg.getByLabel("รหัสผ่าน").fill(PW);
      await pg.locator(".au-form").getByRole("button", { name: "เข้าสู่ระบบ" }).click(); await pg.waitForSelector("nav");
      return pg;
    };
    const savedProfile = async () => (await api("GET", "/business-profile", undefined, reg.cookie)).data;
    // 1) Slow area list: saving is blocked until the saved address is set.
    {
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "th-TH" });
      const pg = await signIn(ctx);
      await pg.route("**/geo/th-areas.json", async (r) => { await new Promise((x) => setTimeout(x, 3000)); await r.continue(); });
      const puts = []; pg.on("request", (r) => { if (r.method() === "PUT" && r.url().includes("/api/business-profile")) puts.push(r.url()); });
      await go(pg, "ตั้งค่ากิจการ"); await pg.waitForSelector(".settings-page form");
      const save = pg.getByRole("button", { name: "บันทึกข้อมูลกิจการ" });
      const whileLoading = { disabled: await save.isDisabled(), status: await pg.locator(".area-picker [role=status]").innerText() };
      await save.click({ force: true }).catch(() => {});
      await pg.locator(".settings-page form").first().evaluate((f) => f.requestSubmit());
      check("slow area list: save blocked while loading, nothing sent", whileLoading.disabled && /กำลังโหลด/.test(whileLoading.status) && puts.length === 0, JSON.stringify(whileLoading));
      await pg.waitForFunction(() => document.querySelector(".settings-page select[name=subdistrict_code]")?.value === "120601", null, { timeout: 15000 });
      check("slow area list: once loaded the saved address is shown and saving is allowed", (await pg.locator("select[name=district_code]").inputValue()) === "1206" && !(await save.isDisabled()));
      await ctx.close();
    }
    // 2) Area list fails: error shown, save blocked, stored codes untouched; retry recovers.
    {
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "th-TH" });
      const pg = await signIn(ctx);
      let fail = true;
      await pg.route("**/geo/th-areas.json", (r) => (fail ? r.fulfill({ status: 503, body: "{}" }) : r.continue()));
      await go(pg, "ตั้งค่ากิจการ"); await pg.waitForSelector(".settings-page form");
      await pg.waitForSelector(".area-picker .error");
      const save = pg.getByRole("button", { name: "บันทึกข้อมูลกิจการ" });
      await pg.locator(".settings-page form").first().evaluate((f) => f.requestSubmit());
      const before = await savedProfile();
      check("area list failure: error says the saved address is kept; save blocked; retry offered", (await pg.locator(".area-picker .error").innerText()).includes("ข้อมูลที่อยู่เดิมยังอยู่ครบ") && (await save.isDisabled()) && (await pg.getByRole("button", { name: "ลองโหลดอีกครั้ง" }).isVisible()));
      check("area list failure: stored address codes unchanged", before.district_code === "1206" && before.subdistrict_code === "120601" && before.province_code === "12");
      await pg.locator(".area-picker").scrollIntoViewIfNeeded();
      await pg.screenshot({ path: path.join(out, "sys02-address-load-failure-desktop.png") });
      fail = false;
      await pg.getByRole("button", { name: "ลองโหลดอีกครั้ง" }).click();
      await pg.waitForFunction(() => document.querySelector(".settings-page select[name=subdistrict_code]")?.value === "120601", null, { timeout: 15000 });
      check("area list failure: retry loads the saved address", !(await save.isDisabled()));
      await ctx.close();
    }
    // 3) Public contact different from internal data: shown, kept on save, replaced only when confirmed.
    {
      const b0 = (await api("GET", "/branding", undefined, reg.cookie)).data;
      await api("PUT", "/branding", { ...b0, contact_phone: "000-111-2222" }, reg.cookie, reg.data.csrf_token);
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "th-TH" });
      const pg = await signIn(ctx);
      await go(pg, "ตั้งค่ากิจการ"); await pg.waitForSelector(".settings-page form");
      await pg.waitForFunction(() => document.querySelector(".settings-page select[name=subdistrict_code]")?.value === "120601");
      const note = pg.locator('[data-public="phone"] .pub-differs');
      check("public value differs: the storefront value is shown with a separate replace choice", (await note.innerText()).includes("000-111-2222") && (await note.locator("[name=replace_phone]").isVisible()));
      await note.scrollIntoViewIfNeeded();
      await pg.screenshot({ path: path.join(out, "sys02-public-differs-desktop.png") });
      await pg.getByRole("button", { name: "บันทึกข้อมูลกิจการ" }).click();
      await pg.waitForFunction(() => /บันทึกข้อมูลกิจการแล้ว/.test(document.querySelector("#toast")?.textContent || ""));
      check("public value differs: saving without confirming keeps the public value", (await api("GET", "/branding", undefined, reg.cookie)).data.contact_phone === "000-111-2222");
      await pg.waitForSelector('[data-public="phone"] [name=replace_phone]');
      await pg.locator('[data-public="phone"] [name=replace_phone]').check();
      await pg.getByRole("button", { name: "บันทึกข้อมูลกิจการ" }).click();
      await pg.waitForFunction(() => !document.querySelector('[data-public="phone"] .pub-differs'));
      check("public value differs: replaced only after the explicit choice", (await api("GET", "/branding", undefined, reg.cookie)).data.contact_phone === "000-000-0001");
      await ctx.close();
    }
  } finally {
    await browser.close(); server.close(); await db.pool.end();
  }
  console.log(`SUMMARY ${results.filter(Boolean).length}/${results.length} PASS (screenshots: ${out})`);
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch((e) => { console.error("SYS-02 BROWSER CHECK ERROR:", e.message); process.exit(2); });
