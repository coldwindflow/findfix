"use strict";
// FINDFIX-HQ-CONNECT-001: development-only. Captures POPULATED screens of the acceptance application (findfix_uat, synthetic data) through real logins for the Engineering HQ evidence set.
// Read-only navigation: nothing is created or changed. Requires `npm run uat:start`. Output: docs/evidence/hq/<name>-<desktop|mobile>.png
const { chromium } = require("@playwright/test");
const crypto = require("node:crypto"), fs = require("node:fs"), path = require("node:path");
const { go } = require("./lib/nav");
const O = process.env.UAT_ORIGIN || "http://127.0.0.1:3285", PW = "Synthetic-password-123", OUT = path.resolve("docs/evidence/hq");
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(O)) throw new Error("loopback only");
fs.mkdirSync(OUT, { recursive: true });
const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
const login = async (email, url = "/api/login", extra = {}) => { const r = await fetch(O + url, { method: "POST", headers: { "Content-Type": "application/json", Origin: O, "Idempotency-Key": crypto.randomUUID(), ...extra }, body: JSON.stringify({ email, password: PW }) }); if (r.status >= 300) throw new Error(email + " " + r.status); return r.headers.get("set-cookie").split(";")[0].split("="); };
const tracking = () => { try { return JSON.parse(fs.readFileSync("acceptance/accounts.json", "utf8")).links.tracking; } catch { return null; } };
const OWNER = "uat-p1@example.test";
// name, who (email | null = public | {network}), start url, action(page, mobile), viewports
const SHOTS = [
  ["storefront", null, "/s/uat-p1", null, ["desktop", "mobile"]],
  ["tracking", null, tracking(), null, ["desktop", "mobile"]],
  ["join-core", null, "/join.html", null, ["desktop", "mobile"]],
  ["marketplace-home", { network: "uat-consumer-mp2@example.test" }, "/marketplace.html", null, ["desktop", "mobile"]],
  ["marketplace-compare", { network: "uat-consumer-mp2@example.test" }, "/marketplace.html#/compare", null, ["mobile"]],
  ["marketplace-requests", { network: "uat-consumer-mp2@example.test" }, "/marketplace.html#/requests", null, ["mobile"]],
  ["customer-home", "uat-customer1@example.test", "/", null, ["desktop", "mobile"]],
  ["customer-booking", "uat-customer1@example.test", "/", async (p) => { await p.getByRole("button", { name: /จองบริการ/ }).first().click(); await p.waitForTimeout(1000); }, ["mobile"]],
  ["partner-home", "uat-p1-tech@example.test", "/", null, ["mobile"]],
  ["partner-job", "uat-p1-tech@example.test", "/", async (p) => { await go(p, "งานบริการ"); await p.waitForTimeout(800); await p.locator(".agenda .ag-item").first().click(); await p.getByRole("dialog").waitFor(); await p.waitForTimeout(400); }, ["mobile"]],
  ["business-calendar", OWNER, "/", async (p) => { await go(p, "ปฏิทินงาน"); await p.getByLabel("ไปยังวันที่", { exact: true }).fill(day(1)); await p.waitForTimeout(900); }, ["desktop", "mobile"]],
  ["business-jobs", OWNER, "/", async (p) => { await go(p, "งานบริการ"); await p.waitForTimeout(900); }, ["desktop", "mobile"]],
  ["dispatch-assign", "uat-dispatcher@example.test", "/", async (p) => { await go(p, "งานบริการ"); await p.waitForTimeout(800); await p.locator(".agenda .ag-item", { has: p.locator(".ag-tech.none") }).first().click(); await p.getByRole("dialog").waitFor(); await p.getByRole("button", { name: "จัด / เปลี่ยนช่าง" }).first().click(); await p.getByRole("dialog").last().getByText(/ช่าง/).first().waitFor(); await p.waitForTimeout(500); }, ["desktop"]],
  ["crm-customers", OWNER, "/", async (p) => { await go(p, "ลูกค้าและสถานที่"); await p.waitForTimeout(600); await p.locator(".ld-row").first().click(); await p.waitForTimeout(700); }, ["desktop", "mobile"]],
  ["finance-documents", "uat-accountant@example.test", "/", async (p) => { await go(p, "การเงินและเอกสาร"); await p.waitForTimeout(900); }, ["desktop", "mobile"]],
  ["finance-profit", "uat-accountant@example.test", "/", async (p) => { await go(p, "การเงินและเอกสาร"); await p.getByRole("tab", { name: "ต้นทุนและกำไร" }).click(); await p.waitForTimeout(900); }, ["desktop"]],
  ["inventory", "uat-accountant@example.test", "/", async (p) => { await go(p, "คลังและจัดซื้อ"); await p.waitForTimeout(900); }, ["desktop", "mobile"]],
  ["growth", OWNER, "/", async (p) => { await go(p, "การเติบโตและลูกค้าสัมพันธ์"); await p.waitForTimeout(900); }, ["desktop"]],
  ["pro-contracts", OWNER, "/", async (p) => { await go(p, "สัญญาองค์กรและ SLA"); await p.waitForTimeout(900); }, ["desktop", "mobile"]],
  ["network-exchange", OWNER, "/", async (p) => { await go(p, "เครือข่ายผู้ให้บริการ"); await p.waitForTimeout(900); }, ["desktop"]],
  ["platform-admin", { platform: "uat-platform-admin@example.test" }, "/platform.html", async (p) => { await p.waitForTimeout(1200); }, ["desktop"]],
];
(async () => {
  const b = await chromium.launch(); const failed = [];
  for (const [name, who, url, action, views] of SHOTS.filter((x) => !process.env.ONLY || process.env.ONLY.split(",").includes(x[0]))) {
    for (const view of views) {
      const mobile = view === "mobile";
      try {
        const ctx = await b.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }, locale: "th-TH", timezoneId: "Asia/Bangkok" });
        if (who) { const [n, v] = typeof who === "string" ? await login(who) : who.network ? await login(who.network, "/api/network/login", { "X-Actor": "network" }) : await login(who.platform, "/api/platform/login"); await ctx.addCookies([{ name: n, value: v, url: O, httpOnly: true, sameSite: "Strict" }]); }
        const p = await ctx.newPage(); await p.goto(url.startsWith("http") ? url : O + url); await p.waitForLoadState("networkidle"); await p.waitForTimeout(1200);
        if (who && typeof who === "string") await p.locator(".app-shell").waitFor();
        if (action) await action(p, mobile);
        await p.screenshot({ path: path.join(OUT, `${name}-${view}.png`), fullPage: false }); await ctx.close();
      } catch (e) { failed.push(`${name}-${view}: ${e.message.split("\n")[0].slice(0, 90)}`); }
    }
  }
  await b.close(); console.log("captured", fs.readdirSync(OUT).length, "files; failed:", failed.length ? "\n" + failed.join("\n") : "none");
})();
