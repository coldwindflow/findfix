"use strict";
// SYS-01 (FF-001, FF-002, FF-006, FF-008) in a real browser, desktop and phone: original logo, password show/hide, field-level Thai errors
// (client and server), focus on the first invalid field, values kept, single submission, registration without a business code, business
// chooser with roles, switch business, keyboard order, no horizontal overflow. Screenshots: FF_EVIDENCE_DIR (default: a temporary folder).
// Run: node --env-file=.env scripts/browser-sys01-test.js
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const ROOT = path.resolve(__dirname, "..");
const { chromium } = require(path.join(ROOT, "node_modules/@playwright/test"));
const { config } = require(path.join(ROOT, "server/config"));
const { database } = require(path.join(ROOT, "server/db"));
const { createApp } = require(path.join(ROOT, "server/app"));
const out = process.env.FF_EVIDENCE_DIR || fs.mkdtempSync(path.join(require("node:os").tmpdir(), "ff-sys01-"));
fs.mkdirSync(out, { recursive: true });
const results = [];
const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${d ? " (" + d + ")" : ""}`); };
(async () => {
  const local = config();
  const db = database(local.databaseUrl);
  const port = local.port + 43, origin = `http://127.0.0.1:${port}`;
  const server = createApp(db, { ...local, port, origin }).listen(port, "127.0.0.1");
  const api = async (method, p, body, cookie, csrf) => {
    const r = await fetch(origin + "/api" + p, { method, headers: { "Content-Type": "application/json", Origin: origin, "Idempotency-Key": crypto.randomUUID(), ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { "X-CSRF-Token": csrf } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => ({})), cookie: (r.headers.get("set-cookie") || "").split(";")[0] };
  };
  const tag = crypto.randomBytes(3).toString("hex"), PW = "Synthetic-password-123";
  const multi = `multi-${tag}@example.test`;
  const setup = [];
  setup.push(await api("POST", "/register", { email: multi, password: PW, name: "สมศรี ทดสอบ", tenant_name: "ร้านแอร์บ้านสุข" }));
  const b = await api("POST", "/register", { email: `owner2-${tag}@example.test`, password: PW, name: "เจ้าของสอง", tenant_name: "Cool Clean Service" });
  setup.push(b);
  const inv = await api("POST", "/invitations", { email: multi, role: "admin" }, b.cookie, b.data.csrf_token);
  setup.push(inv);
  if (setup.some((r) => r.status !== 201)) throw new Error("setup failed: " + JSON.stringify(setup.map((r) => [r.status, r.data.error])));
  const acc = await api("POST", "/invitations/accept", { token: new URL(inv.data.invitation_url).hash.slice(8), name: "สมศรี ทดสอบ", password: PW });
  if (acc.status !== 201) throw new Error("invitation not accepted: " + JSON.stringify(acc.data));
  const browser = await chromium.launch();
  try {
    for (const [label, viewport] of [["desktop", { width: 1366, height: 860 }], ["phone", { width: 390, height: 844 }]]) {
      const ctx = await browser.newContext({ viewport, deviceScaleFactor: label === "phone" ? 2 : 1, locale: "th-TH" });
      const pg = await ctx.newPage();
      const errors = []; pg.on("pageerror", (e) => errors.push(e.message)); pg.on("console", (m) => { if (m.type() === "error" && !/status of (401|409) /.test(m.text())) errors.push(m.text()); });
      const overflow = () => pg.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      await pg.goto(origin + "/");
      await pg.waitForSelector(".au-card form");
      check(`${label}: original logo shown`, await pg.locator(".au-logo img").evaluate((i) => i.getAttribute("src") === "/assets/findfix-logo.jpeg" && i.complete && i.naturalWidth > 0));
      await pg.screenshot({ path: path.join(out, `sys01-login-${label}.png`) });
      // password show/hide
      const pw = pg.getByLabel("รหัสผ่าน");
      const eye = pg.locator(".au-eye");
      await eye.click();
      const shown = (await pw.getAttribute("type")) === "text" && (await eye.getAttribute("aria-pressed")) === "true";
      await eye.click();
      check(`${label}: password show/hide toggles`, shown && (await pw.getAttribute("type")) === "password");
      // keyboard order: email -> password -> show/hide -> submit
      await pg.getByLabel("อีเมล").focus();
      const order = [];
      for (let i = 0; i < 3; i++) { await pg.keyboard.press("Tab"); order.push(await pg.evaluate(() => document.activeElement.name || document.activeElement.className)); }
      check(`${label}: keyboard order`, order[0] === "password" && /au-eye/.test(order[1]) && /au-submit/.test(order[2]), order.join(" > "));
      // empty submit: errors under each field, focus on the first
      await pg.locator(".au-form").getByRole("button", { name: "เข้าสู่ระบบ" }).click();
      const errs = await pg.locator(".au-field.is-invalid").count();
      const focused = await pg.evaluate(() => document.activeElement?.name);
      check(`${label}: empty sign-in shows field errors and focuses the first`, errs === 2 && focused === "email" && (await pg.getByLabel("อีเมล").getAttribute("aria-invalid")) === "true", `${errs} ${focused}`);
      // server error mapped to the field, value kept, single submission with progress
      await pg.getByLabel("อีเมล").fill(multi);
      await pw.fill("wrong-password-123");
      let calls = 0;
      await pg.route("**/api/login", async (route) => { calls++; await new Promise((r) => setTimeout(r, 600)); await route.continue(); });
      const submit = pg.locator(".au-form").getByRole("button", { name: "เข้าสู่ระบบ" });
      await submit.click();
      const during = await pg.locator(".au-submit").evaluate((x) => [x.disabled, x.getAttribute("aria-busy"), x.textContent]);
      await pg.locator(".au-submit").click({ force: true }).catch(() => {});
      await pg.waitForSelector(".au-field.is-invalid .au-err:not([hidden])");
      await pg.unroute("**/api/login");
      check(`${label}: one request only while busy, progress shown`, calls === 1 && during[0] === true && during[1] === "true" && during[2].includes("กำลังดำเนินการ"), `${calls} ${during}`);
      check(`${label}: wrong password shown under the password field, e-mail kept`, (await pg.locator(".au-field.is-invalid .au-err").innerText()).includes("อีเมลหรือรหัสผ่านไม่ถูกต้อง") && (await pg.getByLabel("อีเมล").inputValue()) === multi);
      // registration: no business-code field, client validation, server duplicate e-mail on the e-mail field
      await pg.getByRole("button", { name: "สร้างกิจการ", exact: true }).first().click();
      check(`${label}: no business-code field`, (await pg.locator("[name=slug]").count()) === 0 && (await pg.getByText("รหัสกิจการ (a–z").count()) === 0);
      await pg.locator(".au-form").getByRole("button", { name: "สร้างกิจการ" }).click();
      check(`${label}: empty registration -> 4 field errors, focus on name`, (await pg.locator(".au-field.is-invalid").count()) === 4 && (await pg.evaluate(() => document.activeElement?.name)) === "name");
      await pg.screenshot({ path: path.join(out, `sys01-register-errors-${label}.png`), fullPage: true });
      await pg.getByLabel("ชื่อผู้ใช้งาน").fill("ผู้ทดสอบ");
      await pg.getByLabel("ชื่อกิจการ").fill("ร้านทดสอบ SYS01");
      await pg.getByLabel("อีเมล").fill("not-an-email");
      await pg.getByLabel("รหัสผ่าน (อย่างน้อย 12 ตัวอักษร)").fill("short");
      await pg.locator(".au-form").getByRole("button", { name: "สร้างกิจการ" }).click();
      const invalid = await pg.locator(".au-field.is-invalid input").evaluateAll((xs) => xs.map((x) => x.name));
      check(`${label}: wrong e-mail and short password flagged, other values kept`, invalid.join() === "email,password" && (await pg.getByLabel("ชื่อกิจการ").inputValue()) === "ร้านทดสอบ SYS01");
      await pg.getByLabel("อีเมล").fill(multi);
      await pg.getByLabel("รหัสผ่าน (อย่างน้อย 12 ตัวอักษร)").fill(PW);
      await pg.locator(".au-form").getByRole("button", { name: "สร้างกิจการ" }).click();
      await pg.waitForSelector(".au-field.is-invalid .au-err:not([hidden])");
      check(`${label}: existing e-mail reported on the e-mail field`, (await pg.locator(".au-field.is-invalid input").getAttribute("name")) === "email" && (await pg.locator(".au-field.is-invalid .au-err").innerText()).includes("มีบัญชีแล้ว"));
      check(`${label}: no horizontal overflow (sign-in, registration)`, !(await overflow()));
      // business chooser with roles -> shell -> switch business
      await pg.getByRole("button", { name: "เข้าสู่ระบบ" }).first().click();
      await pg.getByLabel("อีเมล").fill(multi);
      await pg.getByLabel("รหัสผ่าน").fill(PW);
      await pg.locator(".au-form").getByRole("button", { name: "เข้าสู่ระบบ" }).click();
      await pg.waitForSelector(".au-biz");
      const items = await pg.locator(".au-biz").allInnerTexts();
      check(`${label}: "เลือกกิจการ" lists each business with the user's role`, (await pg.getByRole("heading", { name: "เลือกกิจการ" }).count()) === 1 && items.length === 2 && items.some((t) => t.includes("เจ้าของกิจการ")) && items.some((t) => t.includes("ผู้ดูแล")), items.join(" | "));
      check(`${label}: no horizontal overflow (chooser)`, !(await overflow()));
      await pg.screenshot({ path: path.join(out, `sys01-chooser-${label}.png`) });
      await pg.locator(".au-biz", { hasText: "Cool Clean Service" }).click();
      await pg.waitForSelector("nav, [role=navigation]");
      const me = await pg.evaluate(async () => (await fetch("/api/session")).json());
      check(`${label}: chosen business is the session tenant`, me.tenant_name === "Cool Clean Service" && me.role === "admin", `${me.tenant_name} ${me.role}`);
      // Phone: account menu -> "สลับกิจการ"; desktop: the "สลับกิจการ" button beside sign-out.
      if (label === "desktop") { const sw = pg.locator(".switch-btn:visible"); check(`${label}: "สลับกิจการ" offered for a multi-business account`, (await sw.count()) === 1); await sw.click(); await pg.waitForSelector(".au-card form"); check(`${label}: switching returns to sign-in (old session ended)`, (await pg.evaluate(async () => (await fetch("/api/session")).status)) === 401); }
      const account = label === "desktop" ? pg.locator("#never") : pg.locator(".account-btn:visible").first();
      if (label === "desktop") { /* covered above */ } else
      if (await account.count()) {
        await account.click();
        const sw = pg.getByRole("button", { name: "สลับกิจการ" });
        check(`${label}: "สลับกิจการ" offered for a multi-business account`, (await sw.count()) === 1);
        await sw.click();
        await pg.waitForSelector(".au-card form");
        check(`${label}: switching returns to sign-in (old session ended)`, (await pg.evaluate(async () => (await fetch("/api/session")).status)) === 401);
      } else check(`${label}: account menu found`, false, "no account button selector matched");
      check(`${label}: no page or console errors (incl. CSP)`, errors.length === 0, errors.join("; "));
      await ctx.close();
    }
  } finally {
    await browser.close(); server.close(); await db.pool.end();
  }
  console.log(`SUMMARY ${results.filter(Boolean).length}/${results.length} PASS (screenshots: ${out})`);
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch((e) => { console.error("SYS-01 BROWSER CHECK ERROR:", e.message); process.exit(2); });
