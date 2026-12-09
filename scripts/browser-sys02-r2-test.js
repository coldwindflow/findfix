"use strict";
// FINDFIX-UAT-02-FIX-R2 in a real browser (phone 390 and desktop): R2-01 storefront area names, R2-02 help popover on phones, R2-03 dashboard
// shortcut by role, R2-04 tab-scroll hint, R2-05 field errors, R2-06 history before/after, R2-07 save feedback and double press, plus the two
// targeted checks: UAT-02-09 (real JSON download of the own business) and UAT-02-10 (second business with the same account, switching, separate data).
// Run: node --env-file=.env scripts/browser-sys02-r2-test.js   (screenshots: FF_EVIDENCE_DIR)
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const ROOT = path.resolve(__dirname, "..");
const { chromium } = require(path.join(ROOT, "node_modules/@playwright/test"));
const { config } = require(path.join(ROOT, "server/config"));
const { database } = require(path.join(ROOT, "server/db"));
const { createApp } = require(path.join(ROOT, "server/app"));
const { go } = require(path.join(ROOT, "scripts/lib/nav.js"));
const out = process.env.FF_EVIDENCE_DIR || fs.mkdtempSync(path.join(require("node:os").tmpdir(), "ff-sys02r2-"));
fs.mkdirSync(out, { recursive: true });
const results = [];
const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${d ? " (" + d + ")" : ""}`); };
(async () => {
  const local = config();
  const db = database(local.databaseUrl);
  const port = local.port + 46, origin = `http://127.0.0.1:${port}`;
  const server = createApp(db, { ...local, port, origin }).listen(port, "127.0.0.1");
  const api = async (method, p, body, cookie, csrf) => {
    const r = await fetch(origin + "/api" + p, { method, headers: { "Content-Type": "application/json", Origin: origin, "Idempotency-Key": crypto.randomUUID(), ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { "X-CSRF-Token": csrf } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => ({})), cookie: (r.headers.get("set-cookie") || "").split(";")[0] };
  };
  const tag = crypto.randomBytes(3).toString("hex"), PW = "Synthetic-password-123";
  const browser = await chromium.launch();
  try {
    for (const [label, viewport] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1366, height: 900 }]]) {
      const email = `r2-${label}-${tag}@example.test`;
      const reg = await api("POST", "/register", { email, password: PW, name: "เจ้าของร้าน", tenant_name: `ร้านแอร์บ้านสุข ${label}` });
      if (reg.status !== 201) throw new Error("register " + JSON.stringify(reg.data));
      const c = reg.cookie, x = reg.data.csrf_token, slug = (await api("GET", "/session", null, c)).data.slug;
      await api("PATCH", "/booking-controls", { scheduled_enabled: true, urgent_enabled: true }, c, x);
      await api("PUT", "/storefront/settings", { enabled: true, signup_enabled: true, show_prices: true, headline: "ทดสอบ", description: "ทดสอบ" }, c, x);
      await api("PUT", "/service-areas", { areas: [{ area_code: "1009", active: true }, { area_code: "1047", active: true }, { area_code: "1103", active: false }] }, c, x);
      await api("POST", "/service-regions", { code: "EAST-LEGACY", priority: 90, south: 13.6, north: 13.9, west: 100.6, east: 100.9, active: true }, c, x);
      await api("POST", "/customers", { name: `ลูกค้าของร้านแรก ${label}`, phone: "000-000-0101" }, c, x);
      const inv = await api("POST", "/invitations", { email: `r2d-${label}-${tag}@example.test`, role: "dispatcher" }, c, x);
      const disp = await api("POST", "/invitations/accept", { token: new URL(inv.data.invitation_url).hash.slice(8), name: "ผู้จัดงาน", password: PW });
      const ctx = await browser.newContext({ viewport, deviceScaleFactor: label === "phone" ? 2 : 1, locale: "th-TH", acceptDownloads: true });
      const pg = await ctx.newPage();
      const errors = []; pg.on("pageerror", (e) => errors.push(e.message)); pg.on("console", (m) => { if (m.type() === "error" && !/status of (400|401|409) /.test(m.text())) errors.push(m.text()); });
      const overflow = () => pg.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      // ---- R2-01 public storefront
      await pg.goto(`${origin}/s/${slug}`);
      const areaText = await pg.locator("section", { hasText: "พื้นที่ให้บริการ" }).first().innerText();
      check(`${label} R2-01: storefront lists Thai district names with province, not internal ids`, areaText.includes("เขตพระโขนง กรุงเทพมหานคร") && areaText.includes("เขตบางนา กรุงเทพมหานคร") && !/D[0-9]{4}/.test(areaText), areaText.replace(/\n/g, " | "));
      check(`${label} R2-01: a closed area is not listed; an older coordinate zone keeps its own name`, !areaText.includes("บางพลี") && areaText.includes("EAST-LEGACY"));
      await pg.screenshot({ path: path.join(out, `r2-01-storefront-${label}.png`) });
      // ---- sign in
      await pg.goto(origin + "/?login"); await pg.getByLabel("อีเมล").fill(email); await pg.getByLabel("รหัสผ่าน").fill(PW);
      await pg.locator(".au-form").getByRole("button", { name: "เข้าสู่ระบบ" }).click(); await pg.waitForSelector("nav");
      // ---- R2-03 dashboard shortcut
      const shortcut = pg.getByRole("button", { name: "ตั้งค่ากิจการ", exact: true }).filter({ visible: true });
      await pg.waitForSelector("#main [data-dashboard]"); // WP01: a new business has no KPI row (setup leads); the shortcut is in the page head either way
      const dashBtn = pg.locator("#main").getByRole("button", { name: "ตั้งค่ากิจการ", exact: true });
      check(`${label} R2-03: the owner's dashboard has the "ตั้งค่ากิจการ" shortcut in the starter group`, (await dashBtn.count()) === 1);
      await pg.screenshot({ path: path.join(out, `r2-03-dashboard-${label}.png`), fullPage: true });
      const dctx = await browser.newContext({ viewport, locale: "th-TH" });
      await dctx.addCookies([{ name: "ff_session", value: disp.cookie.split("=")[1], url: origin, httpOnly: true, sameSite: "Strict" }]);
      const dpg = await dctx.newPage(); await dpg.goto(origin + "/?login"); await dpg.waitForSelector("#main [data-dashboard]");
      check(`${label} R2-03: a dispatcher (no settings permission) does not get the shortcut`, (await dpg.locator("#main").getByRole("button", { name: "ตั้งค่ากิจการ", exact: true }).count()) === 0);
      await dctx.close();
      await dashBtn.click(); await pg.waitForSelector(".settings-page form");
      check(`${label} R2-03: the shortcut opens business settings`, (await pg.locator(".settings-page h1").innerText()) === "ตั้งค่ากิจการ");
      // ---- R2-04 tabs hint
      const hint = async () => pg.evaluate(() => [document.querySelector(".settings-page .tabs").classList.contains("tabs-more-left"), document.querySelector(".settings-page .tabs").classList.contains("tabs-more-right")]);
      await pg.waitForTimeout(300);
      if (label === "phone") {
        check("phone R2-04: the tab bar shows an arrow on the side with hidden tabs", JSON.stringify(await hint()) === "[false,true]", JSON.stringify(await hint()));
        await pg.screenshot({ path: path.join(out, `r2-04-tabs-${label}.png`) });
        await pg.locator(".settings-page .tabbar").evaluate((b) => { b.scrollLeft = b.scrollWidth; }); await pg.waitForTimeout(250);
        check("phone R2-04: scrolled to the end the arrow moves to the left side", JSON.stringify(await hint()) === "[true,false]", JSON.stringify(await hint()));
        await pg.locator(".settings-page .tabbar").evaluate((b) => { b.scrollLeft = 0; });
      } else check("desktop R2-04: no arrow when every tab fits", JSON.stringify(await hint()) === "[false,false]");
      // ---- R2-05 field errors (profile)
      const puts = []; pg.on("request", (r) => { if (["PUT", "PATCH", "POST"].includes(r.method()) && /\/api\/(business-profile|settings|branches)/.test(r.url())) puts.push(r.method() + " " + r.url()); });
      const f = pg.locator(".settings-page form").first();
      await pg.waitForFunction(() => document.querySelector(".settings-page select[name=province_code]") && !document.querySelector(".settings-page select[name=province_code]").disabled);
      // FINDFIX-SYS02-FOUNDER-PX-V2: contact details stay in "ข้อมูลกิจการ"; the tax id moved to "ข้อมูลเอกสาร" (same record, same rules)
      await f.locator("[name=email]").fill("ไม่ใช่อีเมล"); await f.locator("[name=phone]").fill("12");
      await f.getByRole("button", { name: "บันทึกข้อมูลกิจการ" }).click();
      const errs = await f.locator(".field-err").allInnerTexts();
      const under = await f.locator("[aria-invalid=true]").evaluateAll((xs) => xs.map((i) => [i.name, !!i.closest(".field")?.querySelector(":scope > .field-err")]));
      check(`${label} R2-05: Thai messages under the wrong fields (phone, e-mail), fields marked, nothing sent`, errs.length === 2 && under.length === 2 && under.every(([, ok]) => ok) && puts.length === 0 && (await pg.evaluate(() => document.activeElement.name)) === "phone", JSON.stringify({ errs, under, puts }));
      await pg.screenshot({ path: path.join(out, `r2-05-validation-${label}.png`), fullPage: true });
      await f.locator("[name=email]").fill("shop@example.test");
      check(`${label} R2-05: the message disappears when the field is corrected`, (await f.locator("[name=email]").getAttribute("aria-invalid")) === null && (await f.locator(".field-err").count()) === 1);
      await f.locator("[name=phone]").fill("000-000-0001");
      await pg.getByRole("tab", { name: "ข้อมูลเอกสาร" }).click();
      const d = pg.locator(".settings-page [data-doc-issuer] form");
      await d.waitFor();
      await d.locator("[name=tax_id]").fill("123");
      await d.getByRole("button", { name: "บันทึกข้อมูลผู้ออกเอกสาร" }).click();
      check(`${label} R2-05: a short tax id is marked under its field, nothing sent`, (await d.locator("[name=tax_id]").getAttribute("aria-invalid")) === "true" && puts.length === 0);
      await d.locator("[name=tax_id]").fill("1234567890123");
      await d.getByRole("button", { name: "บันทึกข้อมูลผู้ออกเอกสาร" }).click();
      await pg.waitForSelector(".settings-page [name=tax_id][aria-invalid=true]");
      check(`${label} R2-05: a rule only the server knows (tax-id check digit) is shown under the tax-id field too`, (await d.locator("[name=tax_id]").evaluate((i) => i.closest(".field").querySelector(":scope > .field-err")?.textContent || "")).includes("เลขประจำตัวผู้เสียภาษี"));
      const f2 = d;
      await f2.locator("[name=tax_id]").fill("");
      // ---- R2-02 help on the booking tab + R2-05 buffer
      // SYS02-PX-CLOSURE FIX 04: start interval and travel time are edited only on "เวลาทำงานและการรับจอง"; the booking tab keeps the switches and
      // a summary. The same help checks run on both places and their counts add up (4 switch helps + 2 queue helps).
      await pg.getByRole("tab", { name: "การรับจองและจัดคิว" }).click(); await pg.waitForTimeout(300);
      const vw = viewport.width; let n = 0, allIn = true, noCover = true, noClip = true;
      const helpPass = async (scope, saveName, shotAt) => {
      const helps = pg.locator(scope + " .help-btn"), count = await helps.count();
      const saveBox = async () => (await pg.getByRole("button", { name: saveName }).boundingBox());
      for (let i = 0; i < count; i++) {
        await helps.nth(i).scrollIntoViewIfNeeded(); await helps.nth(i).click();
        const pop = pg.locator(".help-pop:not([hidden])"); const b = await pop.boundingBox(); const sb = await saveBox();
        allIn = allIn && b.x >= 0 && b.x + b.width <= vw + 0.5 && !(await overflow());
        noClip = noClip && (await pop.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
        if (sb) noCover = noCover && (b.y + b.height <= sb.y || b.y >= sb.y + sb.height || b.x + b.width <= sb.x || b.x >= sb.x + sb.width);
        if (shotAt && i === 1) await pg.screenshot({ path: path.join(out, `r2-02-help-${label}.png`) });
        await pg.locator("h1").first().click({ position: { x: 4, y: 4 } });
        if ((await pg.locator(".help-pop:not([hidden])").count()) !== 0) { allIn = false; }
      }
      n += count;
      };
      await helpPass(".settings-page", "บันทึกการเปิดรับจอง", true);
      await pg.getByRole("button", { name: "แก้ไขเวลาทำงาน" }).click();
      await pg.getByRole("heading", { name: "เวลาทำงานและการรับจอง", level: 1 }).waitFor();
      await helpPass("#main form", "บันทึกการจัดคิว", false);
      check(`${label} R2-02: all ${n} explanations open fully inside the screen, never cover the save button, no horizontal overflow, close on a tap elsewhere`, n >= 6 && allIn && noCover && noClip, `${n}`);
      // buffer error
      await pg.locator("[name=buffer_min]").fill("999");
      await pg.getByRole("button", { name: "บันทึกการจัดคิว" }).click();
      check(`${label} R2-05: travel time out of range -> Thai message under the field`, (await pg.locator("[name=buffer_min]").evaluate((i) => i.closest(".field").querySelector(":scope > .field-err")?.textContent || "")).includes("0–240"));
      // ---- R2-07 save feedback: one request on a double press, busy state, confirmation
      await pg.route("**/api/settings", async (r) => { await new Promise((y) => setTimeout(y, 700)); await r.continue(); });
      const patches = []; pg.on("request", (r) => { if (r.method() === "PATCH" && r.url().endsWith("/api/settings")) patches.push(1); });
      await pg.locator("[name=buffer_min]").fill("45"); await pg.locator("[name=step_min]").selectOption("60");
      const save = pg.getByRole("button", { name: "บันทึกการจัดคิว" });
      await save.click(); await save.click({ force: true, timeout: 500 }).catch(() => {});
      const during = await pg.locator("form button[aria-busy=true]").evaluate((b) => [b.disabled, b.textContent]);
      await pg.waitForSelector(".save-ok");
      check(`${label} R2-07: double press sends one request; button shows "กำลังบันทึก…" while busy; "✓ บันทึกการจัดคิวแล้ว" next to the button afterwards`, patches.length === 1 && during[0] && during[1].includes("กำลังบันทึก") && (await pg.locator(".save-ok").innerText()).includes("บันทึกการจัดคิวแล้ว"), `${patches.length} ${during}`);
      await pg.screenshot({ path: path.join(out, `r2-07-save-${label}.png`) });
      await pg.unroute("**/api/settings");
      await go(pg, "ตั้งค่ากิจการ"); await pg.getByRole("tab", { name: "การรับจองและจัดคิว" }).click(); await pg.waitForSelector("[data-setting=urgent_enabled]");
      await pg.locator("[data-setting=urgent_enabled] input").uncheck(); await pg.locator("[data-setting=published_days_only] input").check();
      await pg.getByRole("button", { name: "บันทึกการเปิดรับจอง" }).click(); await pg.waitForSelector("[data-setting] ~ * .save-ok, .switches .save-ok, form.switches ~ .save-ok, .save-ok");
      // ---- R2-06 history shows before/after
      await pg.getByRole("tab", { name: "ประวัติการเปลี่ยนแปลง" }).click(); await pg.waitForSelector(".audit-item");
      const hist = await pg.locator(".audit-list").innerText();
      check(`${label} R2-06: history shows old -> new for start-time interval, travel time and the booking switches`, hist.includes("ช่วงเวลาเริ่มงานที่ให้เลือก (นาที): 30 → 60") && hist.includes("เวลาเดินทางหลังงาน (นาที): 30 → 45") && hist.includes("เปิดรับงานด่วน: เปิด → ปิด") && hist.includes("รับจองเฉพาะวันที่ช่างลงตาราง: ปิด → เปิด"));
      await pg.screenshot({ path: path.join(out, `r2-06-history-${label}.png`), fullPage: true });
      // ---- R2-05 branch form + manual area; R2-07 area saving
      await pg.getByRole("tab", { name: "สาขา", exact: true }).click(); await pg.waitForSelector(".settings-page [name=address]");
      await pg.locator(".settings-page").getByRole("button", { name: "เพิ่มสาขา", exact: true }).click();
      check(`${label} R2-05: branch form -> messages under name and address`, (await pg.locator(".settings-page .field-err").allInnerTexts()).join("|") === "กรุณากรอกชื่อสาขา|กรุณากรอกที่อยู่สาขา");
      await pg.getByRole("tab", { name: "พื้นที่ให้บริการ" }).click(); await pg.waitForSelector(".area-manual");
      await pg.locator(".area-manual").getByRole("button", { name: "เพิ่มพื้นที่", exact: true }).click();
      check(`${label} R2-05: add area without choosing -> message under the picker`, (await pg.locator(".area-manual .field-err").innerText()).includes("กรุณาเลือกจังหวัด"));
      await pg.route("**/api/service-areas", async (r) => { if (r.request().method() === "PUT") await new Promise((y) => setTimeout(y, 700)); await r.continue(); });
      const areaPuts = []; pg.on("request", (r) => { if (r.method() === "PUT" && r.url().endsWith("/api/service-areas")) areaPuts.push(1); });
      await pg.locator(".area-manual select[name=province_code]").selectOption("12"); await pg.locator(".area-manual select[name=district_code]").selectOption("1206");
      await pg.locator(".area-manual").getByRole("button", { name: "เพิ่มพื้นที่", exact: true }).click();
      const locked = [await pg.locator('[data-area="1009"] input[type=checkbox]').isDisabled(), await pg.locator(".area-manual").getByRole("button", { name: "เพิ่มพื้นที่", exact: true }).isDisabled()];
      await pg.waitForSelector('[data-area="1206"]', { timeout: 15000 });
      check(`${label} R2-07: while an area change is saving the switches and the add button are locked, and only one request is sent`, locked.every(Boolean) && areaPuts.length === 1, JSON.stringify(locked) + " " + areaPuts.length);
      await pg.unroute("**/api/service-areas");
      // ---- UAT-02-09 real JSON download
      await pg.getByRole("tab", { name: "จัดการข้อมูล" }).click();
      const [dl] = await Promise.all([pg.waitForEvent("download"), pg.getByRole("button", { name: "ดาวน์โหลดสำเนาข้อมูลกิจการ" }).click()]);
      const file = await dl.path(); const copy = JSON.parse(fs.readFileSync(file, "utf8")); const text = JSON.stringify(copy);
      check(`${label} UAT-02-09: the downloaded file is real JSON of THIS business (id, profile, its customer), nothing of other businesses`, copy.tenant_id === reg.data.tenant_id && copy.business_profile?.slug === slug && text.includes(`ลูกค้าของร้านแรก ${label}`) && !text.includes("password_hash") && /^findfix-.*\.json$/.test(dl.suggestedFilename()), `${dl.suggestedFilename()} ${Object.keys(copy).length} sections`);
      // ---- UAT-02-10 second business with the same account, switching, separate data
      const account = pg.locator(label === "phone" ? ".account-btn:visible" : ".profile-btn:visible").first();
      await account.click(); await pg.waitForSelector("dialog[open] .biz-add"); await pg.locator("dialog[open] .biz-add").click();
      await pg.locator("dialog[open] [name=tenant_name]").fill(`ร้านที่สอง ${label}`); await pg.locator("dialog[open] .biz-step [name=password]").fill(PW);
      await pg.locator("dialog[open] .biz-step").getByRole("button", { name: "สร้างกิจการ" }).click();
      await pg.waitForFunction(() => !document.querySelector("dialog[open]")); await pg.waitForSelector("nav");
      const second = await pg.evaluate(async () => (await fetch("/api/session")).json());
      check(`${label} UAT-02-10: a second business is created with the same account and entered as owner`, second.tenant_name === `ร้านที่สอง ${label}` && second.role === "owner" && second.tenant_id !== reg.data.tenant_id);
      await pg.evaluate(async (name) => { const s = await (await fetch("/api/session")).json(); await fetch("/api/customers", { method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": s.csrf_token, "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify({ name, phone: "000-000-0202" }) }); }, `ลูกค้าของร้านที่สอง ${label}`);
      const exp2 = await pg.evaluate(async () => JSON.stringify(await (await fetch("/api/export")).json()));
      check(`${label} UAT-02-10: the second business's export has only its own customer, a different tenant id and its own profile`, exp2.includes(`ลูกค้าของร้านที่สอง ${label}`) && !exp2.includes(`ลูกค้าของร้านแรก ${label}`) && JSON.parse(exp2).tenant_id === second.tenant_id && JSON.parse(exp2).business_profile.name === `ร้านที่สอง ${label}`);
      await account.click(); await pg.waitForSelector("dialog[open] .biz-item");
      await pg.screenshot({ path: path.join(out, `r2-10-switcher-${label}.png`) });
      await pg.locator("dialog[open] .biz-item").click(); await pg.locator("dialog[open] .biz-step [name=password]").fill(PW);
      await pg.locator("dialog[open] .biz-step").getByRole("button", { name: "สลับไปกิจการนี้" }).click();
      await pg.waitForFunction(() => !document.querySelector("dialog[open]")); await pg.waitForSelector("nav");
      const first = await pg.evaluate(async () => (await fetch("/api/session")).json());
      const exp1 = await pg.evaluate(async () => JSON.stringify(await (await fetch("/api/export")).json()));
      check(`${label} UAT-02-10: switching back shows the first business with its own data only`, first.tenant_id === reg.data.tenant_id && exp1.includes(`ลูกค้าของร้านแรก ${label}`) && !exp1.includes(`ลูกค้าของร้านที่สอง ${label}`));
      check(`${label}: no page or console errors`, errors.length === 0, errors.join("; "));
      await ctx.close();
    }
  } finally {
    await browser.close(); server.close(); await db.pool.end();
  }
  console.log(`SUMMARY ${results.filter(Boolean).length}/${results.length} PASS (screenshots: ${out})`);
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch((e) => { console.error("SYS-02 R2 CHECK ERROR:", e.message); process.exit(2); });
