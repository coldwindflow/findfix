"use strict";
// FF-V2-B12: Customer Home performance on the same synthetic data, cold cache, 390x844 (and 1440x900). Run from a worktree root:
//   node --env-file=.env scripts/perf-customer-home.js <out.json>
// Measures requests, transferred bytes, image bytes, DOMContentLoaded, load, LCP and CLS (Chromium PerformanceObserver). Synthetic data only.
const { chromium } = require(require("node:path").join(process.cwd(), "node_modules/@playwright/test"));
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { harness } = require(path.join(process.cwd(), "test/integration/helpers"));
const { withTestDatabase } = require(path.join(process.cwd(), "scripts/test-database"));
const { config } = require(path.join(process.cwd(), "server/config"));

withTestDatabase(async () => {
  process.env.TRACKING_LINK_KEY ||= crypto.randomBytes(32).toString("hex");
  const origin = config().origin, h = await harness();
  const must = async (m, p, b, s) => { const r = await h.request(m, p, b, s, { "Idempotency-Key": crypto.randomUUID() }); if (r.status >= 300) throw new Error(`${p} ${r.status}`); return r.data; };
  const owner = await h.register("perf");
  for (const [name, price] of [["ล้างแอร์ผนัง", 65000], ["ซ่อมท่อประปารั่ว", 80000], ["ติดตั้งปลั๊กไฟ", 45000], ["ทำความสะอาดบ้าน", 150000], ["ทาสีผนังห้อง", 300000], ["ซ่อมแซมทั่วไป", 50000]])
    await must("POST", "/api/services", { name, price_satang: price, first_min: 60, additional_min: 30 }, owner);
  const customer = await h.invite(owner, "customer", "perf-customer");
  await must("POST", "/api/customer-profile", { name: "คุณลูกค้าสังเคราะห์", phone: "0000000001" }, customer);
  await must("POST", "/api/sites", { name: "บ้านทดสอบ", address: "99 ถนนสมมติ กรุงเทพ" }, customer);
  const browser = await chromium.launch({ headless: true });
  const out = {};
  try {
    for (const [label, viewport] of [["390", { width: 390, height: 844 }], ["1440", { width: 1440, height: 900 }]]) {
      const runs = [];
      for (let i = 0; i < 3; i++) {
        const ctx = await browser.newContext({ viewport, serviceWorkers: "block" });
        await ctx.addCookies([{ name: "ff_session", value: customer.cookie.split("=")[1], url: origin, httpOnly: true, sameSite: "Strict" }]);
        const page = await ctx.newPage();
        await page.addInitScript(() => {
          window.__lcp = 0; window.__cls = 0;
          new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true });
          new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: "layout-shift", buffered: true });
        });
        await page.goto(origin + "/", { waitUntil: "networkidle" });
        await page.waitForTimeout(800);
        runs.push(await page.evaluate(() => {
          const nav = performance.getEntriesByType("navigation")[0], res = performance.getEntriesByType("resource");
          const sum = (f) => res.filter(f).reduce((n, r) => n + (r.transferSize || r.encodedBodySize || 0), 0);
          return { requests: res.length + 1, transfer_kb: Math.round((sum(() => true) + (nav.transferSize || 0)) / 1024), image_kb: Math.round(sum((r) => r.initiatorType === "img" || /\.(webp|png|jpe?g|svg)$/.test(r.name)) / 1024),
            dcl_ms: Math.round(nav.domContentLoadedEventEnd), load_ms: Math.round(nav.loadEventEnd), lcp_ms: Math.round(window.__lcp), cls: Number(window.__cls.toFixed(4)) };
        }));
        await ctx.close();
      }
      const median = (k) => runs.map((r) => r[k]).sort((a, b) => a - b)[1];
      out[label] = Object.fromEntries(Object.keys(runs[0]).map((k) => [k, median(k)]));
    }
  } finally { await browser.close(); await h.close(); }
  fs.writeFileSync(process.argv[2] || "perf.json", JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out));
}).catch((e) => { console.error(e); process.exit(1); });
