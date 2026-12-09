"use strict";
// FF-MOBILE-01: public/native.js in a real browser on a disposable database (synthetic data). The website must be unchanged; inside an app
// shell (a simulated Capacitor bridge, the same calls the native bridge answers) the page goes edge to edge with safe areas, links to this site
// stay in the app, other hosts are ignored, the Android back button exits only at the root, push returns the device token, and an account of
// another kind is told which app to use (the server still decides every permission).
const { chromium } = require("@playwright/test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { harness } = require("../test/integration/helpers");
const { withTestDatabase } = require("./test-database");
const { config } = require("../server/config");

let passed = 0;
const check = (name, ok, detail = "") => { assert.ok(ok, `${name} ${detail}`); passed++; console.log(`  ok  ${name}`); };
// What the native shell provides to the page (Capacitor 9 native-bridge.js API): nativePromise, addListener, PluginHeaders, getPlatform.
const fakeBridge = () => {
  const calls = [], listeners = {};
  window.__calls = calls; window.__fire = (p, e, d) => (listeners[`${p}:${e}`] || []).forEach((f) => f(d));
  window.Capacitor = {
    isNativePlatform: () => true, getPlatform: () => "android",
    PluginHeaders: ["App", "PushNotifications", "SplashScreen", "Geolocation", "Camera", "BiometricAuthNative"].map((name) => ({ name, methods: [] })),
    nativePromise: (plugin, method, options) => {
      calls.push(`${plugin}.${method}`);
      if (plugin === "PushNotifications" && method === "requestPermissions") return Promise.resolve({ receive: "granted" });
      if (plugin === "PushNotifications" && method === "register") { setTimeout(() => window.__fire("PushNotifications", "registration", { value: "device-token-synthetic" }), 10); return Promise.resolve(); }
      if (plugin === "BiometricAuthNative" && method === "checkBiometry") return Promise.resolve({ isAvailable: true });
      return Promise.resolve({});
    },
    addListener: (plugin, event, cb) => { (listeners[`${plugin}:${event}`] ||= []).push(cb); return Promise.resolve({ remove() {} }); },
  };
};
async function run() {
  process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
  const origin = config().origin;
  const h = await harness();
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  try {
    const owner = await h.register("mob");
    const customer = await h.invite(owner, "customer", "mob-customer");
    const session = (s) => [{ name: "ff_session", value: s.cookie.split("=")[1], url: origin, httpOnly: true, sameSite: "Strict" }];
    const UA = "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";

    // 1. The website: native.js loads and does nothing.
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }); await ctx.addCookies(session(owner));
      const page = await ctx.newPage(); page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(origin + "/?login"); await page.locator("nav.nav").first().waitFor();
      const s = await page.evaluate(() => ({ cls: document.documentElement.className, vp: document.querySelector('meta[name="viewport"]').content, avail: globalThis.FindFixNative?.available, notice: !!document.querySelector(".ff-native-role") }));
      check("website: native.js loaded and inactive (no app class, viewport unchanged, no notice)", s.avail === false && !/ff-native/.test(s.cls) && !/viewport-fit/.test(s.vp) && !s.notice, JSON.stringify(s));
      for (const p of ["/portal.html", "/marketplace.html", "/join.html"]) {
        await page.goto(origin + p); await page.waitForFunction(() => globalThis.FindFixNative !== undefined, null, { timeout: 15000 });
        check(`website ${p}: native.js present and inactive`, await page.evaluate(() => FindFixNative.available === false && !document.documentElement.classList.contains("ff-native")));
      }
      await ctx.close();
    }
    // 2. Business app, owner: edge to edge, no notice, splash hidden, deep links, back button, push token.
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: UA + " FindFixApp/business" }); await ctx.addCookies(session(owner));
      await ctx.addInitScript(fakeBridge);
      const page = await ctx.newPage(); page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(origin + "/?app=business"); await page.locator("nav.nav").first().waitFor();
      await page.waitForFunction(() => window.__calls.includes("SplashScreen.hide"));
      await page.waitForTimeout(800);
      const s = await page.evaluate(() => ({ cls: document.documentElement.className, app: document.documentElement.dataset.app, vp: document.querySelector('meta[name="viewport"]').content, notice: !!document.querySelector(".ff-native-role"), scrim: getComputedStyle(document.body, "::before").position }));
      check("business app (owner): edge to edge with the safe-area layer, splash hidden, no wrong-app notice", /ff-native ff-native--android/.test(s.cls) && s.app === "business" && /viewport-fit=cover/.test(s.vp) && !s.notice && s.scrim === "fixed", JSON.stringify(s));
      check("push: permission, registration, device token returned (no sending configured)", (await page.evaluate(() => FindFixNative.pushToken())) === "device-token-synthetic");
      check("biometrics available through the shell", await page.evaluate(() => FindFixNative.biometricAvailable()));
      await page.evaluate(() => window.__fire("App", "appUrlOpen", { url: "https://evil.example/steal" }));
      await page.waitForTimeout(500);
      check("a link to another host does not navigate the app", new URL(page.url()).origin === origin);
      await Promise.all([page.waitForURL(/marketplace\.html/), page.evaluate((o) => window.__fire("App", "appUrlOpen", { url: o + "/marketplace.html?from=link" }), origin)]);
      check("a FindFix link opens inside the app", page.url() === origin + "/marketplace.html?from=link");
      await page.evaluate(() => window.__fire("App", "backButton", { canGoBack: false }));
      check("Android back at the first page closes the app", await page.evaluate(() => window.__calls.includes("App.exitApp")));
      await ctx.close();
    }
    // 3. Business app, customer account: told which app to use; the server still serves the customer's own pages only.
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: UA + " FindFixApp/business" }); await ctx.addCookies(session(customer));
      await ctx.addInitScript(fakeBridge);
      const page = await ctx.newPage(); page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(origin + "/?app=business");
      await page.locator(".ff-native-role").waitFor({ timeout: 15000 });
      check("business app with a customer account: notice names the customer app", (await page.locator(".ff-native-role").innerText()).includes("ลูกค้า"));
      const r = await page.evaluate(async () => (await fetch("/api/branding", { credentials: "same-origin" })).status);
      check("the app changes no permission: a customer still cannot read the owner-only business branding", r === 403, String(r));
      await page.screenshot({ path: require("node:path").join(require("node:os").tmpdir(), "ff-mobile-shell-notice.png") });
      await ctx.close();
    }
    // 4. Deep-link trust files are not served until the store identities are configured.
    for (const p of ["/.well-known/assetlinks.json", "/.well-known/apple-app-site-association"]) {
      const r = await fetch(origin + p);
      check(`${p}: 404 while no store identity is configured`, r.status === 404, String(r.status));
    }
    // 5. Technician app, signed out: business technicians sign in here; partner technicians are sent to the partner portal.
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: UA + " FindFixApp/technician" });
      await ctx.addInitScript(fakeBridge);
      const page = await ctx.newPage(); page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(origin + "/?app=technician");
      await page.locator(".au-public [data-partner-portal]").waitFor({ timeout: 15000 });
      check("technician app sign-in: partner technicians are pointed to the partner portal", (await page.locator(".au-public [data-partner-portal]").getAttribute("href")) === "/portal.html");
      await ctx.close();
    }
    check("no page errors", errors.length === 0, errors.join("; "));
  } finally {
    await browser.close(); await h.close();
  }
  console.log(`SUMMARY ${passed}/${passed} PASS`);
}
withTestDatabase(run).catch((e) => { console.error(e); process.exit(1); });
