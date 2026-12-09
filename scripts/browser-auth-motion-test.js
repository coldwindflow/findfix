"use strict";
// FF-AUTH-003-A: the V3 sign-in visuals in a real browser: five viewport widths plus a short landscape one, no horizontal overflow,
// motion layer running (computed transforms change over time), pause button (state kept after reload), prefers-reduced-motion,
// nothing over the form, soft-keyboard viewport, text contrast on the navy canvas, platform logo file unchanged, sign-in still works.
// Screenshots (and short videos when FF_EVIDENCE_DIR is set): FF_EVIDENCE_DIR or a temporary folder.
// Run: node --env-file=.env scripts/browser-auth-motion-test.js
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const ROOT = path.resolve(__dirname, "..");
const { chromium } = require(path.join(ROOT, "node_modules/@playwright/test"));
const { config } = require(path.join(ROOT, "server/config"));
const { database } = require(path.join(ROOT, "server/db"));
const { createApp } = require(path.join(ROOT, "server/app"));
const withVideo = Boolean(process.env.FF_EVIDENCE_DIR);
const out = process.env.FF_EVIDENCE_DIR || fs.mkdtempSync(path.join(require("node:os").tmpdir(), "ff-auth-motion-"));
fs.mkdirSync(out, { recursive: true });
const results = [];
const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${d ? " (" + d + ")" : ""}`); };
const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const rgb = (s) => (s.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
(async () => {
  const local = config();
  const db = database(local.databaseUrl);
  const port = local.port + 45, origin = `http://127.0.0.1:${port}`;
  const server = createApp(db, { ...local, port, origin }).listen(port, "127.0.0.1");
  const tag = crypto.randomBytes(3).toString("hex"), PW = "Synthetic-password-123", email = `motion-${tag}@example.test`;
  const reg = await fetch(origin + "/api/register", { method: "POST", headers: { "Content-Type": "application/json", Origin: origin, "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify({ email, password: PW, name: "ผู้ทดสอบ", tenant_name: "ร้านทดสอบ Motion" }) });
  if (reg.status !== 201) throw new Error("register " + reg.status);
  const browser = await chromium.launch();
  const sample = (pg) => pg.evaluate(() => Object.fromEntries([...document.querySelectorAll(".ff-auth-motion__ribbon")].map((r) => [r.className.match(/--(\w+)$|--(\w+) /)?.[1] || r.className.split("--").pop(), getComputedStyle(r).transform])));
  const state = (pg) => pg.evaluate(() => [...document.querySelectorAll(".ff-auth-motion__ribbon, .ff-auth-motion__glow")].map((e) => getComputedStyle(e).animationName));
  try {
    // 1. logo untouched: the served platform logo equals the committed file
    const ctx0 = await browser.newContext();
    const served = Buffer.from(await (await ctx0.request.get(origin + "/assets/findfix-logo.jpeg")).body());
    const disk = fs.readFileSync(path.join(ROOT, "assets/findfix-logo.jpeg"));
    check("platform logo served unchanged (bytes equal the committed file)", crypto.createHash("sha256").update(served).digest("hex") === crypto.createHash("sha256").update(disk).digest("hex"));
    await ctx0.close();
    // 2. viewports
    for (const [label, w, h] of [["320", 320, 640], ["375", 375, 667], ["390", 390, 844], ["768", 768, 1024], ["1440", 1440, 900], ["landscape-844x390", 844, 390]]) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: w < 500 ? 2 : 1, locale: "th-TH", ...(withVideo && (label === "1440" || label === "390") ? { recordVideo: { dir: path.join(out, "video-" + label), size: { width: w, height: h } } } : {}) });
      const pg = await ctx.newPage();
      const errors = []; pg.on("pageerror", (e) => errors.push(e.message)); pg.on("console", (m) => { if (m.type() === "error" && !/status of 401 /.test(m.text())) errors.push(m.text()); });
      await pg.goto(origin + "/?login");
      await pg.waitForSelector(".au-card form");
      await pg.waitForTimeout(700);
      const overflow = await pg.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      check(`${label}: no horizontal overflow`, !overflow);
      const submit = await pg.locator(".au-submit").boundingBox();
      if (h >= 640) check(`${label}: sign-in button visible on the first screen`, submit.y + submit.height <= h + 1, `${Math.round(submit.y + submit.height)} of ${h}`);
      else check(`${label}: sign-in button reachable by scrolling`, (await pg.locator(".au-submit").evaluate((e) => { e.scrollIntoView(); const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 1; })));
      check(`${label}: layout is ${w > 800 ? "split (hero + card)" : "single column"}`, (await pg.locator(".au-hero").isVisible()) === w > 800);
      await pg.locator("[name=email]").scrollIntoViewIfNeeded(); // the field itself must be on screen before asking what is on top of it
      const first = await pg.locator("[name=email]").boundingBox();
      const topEl = await pg.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e?.closest("input")?.name || e?.tagName; }, [first.x + 20, first.y + first.height / 2]);
      check(`${label}: nothing covers the form (motion layer is behind it)`, topEl === "email", String(topEl));
      const a = await sample(pg); await pg.waitForTimeout(1500); const b = await sample(pg);
      check(`${label}: ribbons move (blue, green, gold transforms change over time)`, ["blue", "green", "gold"].every((k) => a[k] && b[k] && a[k] !== b[k]), JSON.stringify(Object.keys(a)));
      await pg.screenshot({ path: path.join(out, `auth-motion-${label}.png`) });
      if (label === "390" || label === "1440") {
        const typed = await pg.locator(".au-card").boundingBox();
        await pg.locator("[name=email]").fill("ผู้ทดสอบ@example.test");
        await pg.waitForTimeout(400);
        const after = await pg.locator(".au-card").boundingBox();
        check(`${label}: typing does not move the card`, Math.abs(typed.y - after.y) < 1 && Math.abs(typed.x - after.x) < 1);
        await pg.locator("[name=email]").fill("");
      }
      check(`${label}: no page or console errors`, errors.length === 0, errors.join("; "));
      await ctx.close();
    }
    // 3. pause button: stops every animation, keeps the choice after reload, resumes
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "th-TH" });
      const pg = await ctx.newPage();
      await pg.goto(origin + "/?login"); await pg.waitForSelector(".au-card form");
      const running = await state(pg);
      check("motion on by default: ribbons and glow have animations", running.length === 4 && running.every((n) => n !== "none"), running.join(","));
      await pg.getByRole("button", { name: "หยุดภาพเคลื่อนไหว" }).click();
      const paused = await state(pg), s1 = await sample(pg); await pg.waitForTimeout(800); const s2 = await sample(pg);
      check("pause button stops all animation and the ribbons stay still", paused.every((n) => n === "none") && JSON.stringify(s1) === JSON.stringify(s2) && (await pg.locator(".au-motion-toggle").getAttribute("aria-pressed")) === "true");
      await pg.getByLabel("อีเมล").fill("a@example.test");
      await pg.getByRole("button", { name: "สร้างกิจการ" }).first().click();
      check("choice survives switching sign-in / create-business tabs", (await state(pg)).every((n) => n === "none"));
      await pg.reload(); await pg.waitForSelector(".au-card form");
      check("choice is remembered after reload", (await state(pg)).every((n) => n === "none"));
      await pg.getByRole("button", { name: "เปิดภาพเคลื่อนไหว" }).click();
      check("motion resumes", (await state(pg)).every((n) => n !== "none"));
      // the animation is not restarted by a tab switch: the same blue-ribbon timeline keeps counting
      const timeline = () => pg.evaluate(() => document.getAnimations().find((x) => x.animationName === "ff-auth-drift-blue")?.currentTime ?? -1);
      await pg.waitForTimeout(1200);
      const before = await timeline();
      await pg.getByRole("button", { name: "เข้าสู่ระบบ", exact: true }).first().click();
      await pg.waitForSelector(".au-card form");
      const afterSwitch = await timeline();
      check("switching tabs does not restart the motion (same timeline keeps counting)", before > 1000 && afterSwitch >= before, `${Math.round(before)} -> ${Math.round(afterSwitch)} ms`);
      await ctx.close();
    }
    // 4. reduced motion (device setting)
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "th-TH", reducedMotion: "reduce" });
      const pg = await ctx.newPage();
      await pg.goto(origin + "/?login"); await pg.waitForSelector(".au-card form");
      const names = await state(pg);
      check("prefers-reduced-motion: no animation at all", names.every((n) => n === "none") && (await pg.evaluate(() => getComputedStyle(document.querySelector(".au-card")).animationName)) === "none");
      check("prefers-reduced-motion: the pause control says motion is already off", (await pg.locator(".au-motion-toggle").isDisabled()) && (await pg.locator(".au-motion-toggle").innerText()).includes("ปิดตามการตั้งค่าอุปกรณ์"));
      await pg.screenshot({ path: path.join(out, "auth-motion-reduced-390.png") });
      await ctx.close();
    }
    // 5. soft keyboard: a short visual viewport (about 40% of the screen); the focused field stays reachable, no overflow, card stable
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: "th-TH", hasTouch: true, isMobile: true });
      const pg = await ctx.newPage();
      await pg.goto(origin + "/?login"); await pg.waitForSelector(".au-card form");
      await pg.setViewportSize({ width: 390, height: 360 });
      await pg.locator("[name=password]").focus();
      await pg.waitForTimeout(400);
      const box = await pg.locator("[name=password]").boundingBox();
      check("soft keyboard (390x360): focused field inside the visible area, sign-in button reachable, no overflow", box.y >= 0 && box.y + box.height <= 360 + 1 && !(await pg.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)) && (await pg.locator(".au-submit").evaluate((e) => { e.scrollIntoView(); const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 1; })));
      await pg.screenshot({ path: path.join(out, "auth-motion-keyboard-390x360.png") });
      await ctx.close();
    }
    // 6. contrast of text on the navy canvas (worst case: the lightest ribbon colour at its opacity under the text)
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "th-TH" });
      const pg = await ctx.newPage();
      await pg.goto(origin + "/?login"); await pg.waitForSelector(".au-card form");
      const navy = [4, 25, 66], lightRibbon = [35, 139, 209];
      const worst = navy.map((c, i) => Math.round(c * 0.5 + lightRibbon[i] * 0.5));
      const colors = await pg.evaluate(() => Object.fromEntries([".au-kicker", ".au-hero h1", ".au-intro", ".au-foot", ".au-motion-toggle"].map((s) => [s, getComputedStyle(document.querySelector(s)).color])));
      const low = Object.entries(colors).filter(([, c]) => ratio(rgb(c), worst) < 4.5).map(([s, c]) => `${s} ${ratio(rgb(c), worst).toFixed(2)}`);
      check("text on the navy canvas keeps contrast >= 4.5:1 (even over the lightest ribbon tone)", low.length === 0, low.join("; ") || Object.entries(colors).map(([s, c]) => `${s}:${ratio(rgb(c), worst).toFixed(1)}`).join(" "));
      await ctx.close();
    }
    // 7. sign-in still works with the existing account; the motion layer is gone inside the app
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "th-TH" });
      const pg = await ctx.newPage();
      await pg.goto(origin + "/?login");
      await pg.getByLabel("อีเมล").fill(email); await pg.getByLabel("รหัสผ่าน").fill(PW);
      await pg.locator(".au-form").getByRole("button", { name: "เข้าสู่ระบบ" }).click();
      await pg.waitForSelector("nav");
      check("sign-in with the existing account works; no motion layer in the application", (await pg.locator(".ff-auth-motion").count()) === 0 && (await pg.evaluate(async () => (await fetch("/api/session")).status)) === 200);
      await ctx.close();
    }
  } finally {
    await browser.close(); server.close(); await db.pool.end();
  }
  console.log(`SUMMARY ${results.filter(Boolean).length}/${results.length} PASS (evidence: ${out})`);
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch((e) => { console.error("AUTH MOTION CHECK ERROR:", e.message); process.exit(2); });
