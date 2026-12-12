"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { execFileSync } = require("node:child_process");
const { chromium } = require("@playwright/test");
const { withTestDatabase } = require("./test-database");
const { createApp } = require("../server/app");
const { config } = require("../server/config");
const { database } = require("../server/db");

const baseline = "8d0c20ea5dea0fcc38cef50042b8918acaffb57d";
const previousDir = process.env.FF_PREVIOUS_RELEASE_DIR;
if (!previousDir) throw new Error("Set FF_PREVIOUS_RELEASE_DIR to the checked-out SYS-02 R3 baseline");
const gitSHA = cwd => execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();

withTestDatabase(async () => {
  assert.equal(gitSHA(previousDir), baseline);
  const cfg = config(), db = database(cfg.databaseUrl);
  const previous = require(path.join(previousDir, "server/app.js")).createApp(db, cfg);
  const next = createApp(db, cfg);
  let upgraded = false;
  const server = http.createServer((req, res) => {
    if (!upgraded && /^\/(?:[a-z.-]+\.(?:js|css))$/.test(req.url) && req.url !== "/sw.js") {
      // Simulate the prior edge browser TTL for stable module and stylesheet URLs.
      const setHeader = res.setHeader.bind(res);
      res.setHeader = (key, value) => setHeader(key, key.toLowerCase() === "cache-control" ? "public, max-age=14400" : value);
    }
    (upgraded ? next : previous)(req, res);
  });
  // Use an on-disk browser profile for both releases, including the same open tab across the switch.
  const context = await chromium.launchPersistentContext("");
  try {
    await new Promise((resolve, reject) => server.listen(cfg.port, "127.0.0.1", resolve).once("error", reject));
    const reg = await context.request.post(cfg.origin + "/api/register", {
      headers: { Origin: cfg.origin }, data: { email: "release-update@example.test", name: "Synthetic owner",
        tenant_name: "Synthetic release update", password: "Synthetic-password-123" },
    });
    assert.equal(reg.status(), 201);
    const before = await reg.json();
    const [page] = context.pages();
    const staleCSS = page.waitForResponse(r => r.url() === cfg.origin + "/styles.css");
    const staleModule = page.waitForResponse(r => r.url() === cfg.origin + "/business-setup.js");
    await page.goto(cfg.origin);
    for (const response of await Promise.all([staleCSS, staleModule]))
      assert.equal(response.headers()["cache-control"], "public, max-age=14400");
    await page.locator(".setup-guide [data-setup-status]").last().waitFor();
    await page.waitForFunction(async () => navigator.serviceWorker.controller && (await caches.keys()).includes("findfix-shell-v4"));
    await page.evaluate(() => localStorage.setItem("synthetic-prior-preference", "preserved"));
    assert.equal(await page.locator('meta[name="findfix-build"]').count(), 0);
    const cookies = await context.cookies();

    upgraded = true;
    const nav = await page.goto(cfg.origin);
    assert.equal(nav.headers()["cache-control"], "no-store");
    const build = await (await context.request.get(cfg.origin + "/api/public/release")).json();
    assert.equal(build.build_sha, gitSHA(path.resolve(__dirname, "..")));
    assert.notEqual(build.build_sha, baseline, "run the release upgrade proof from a committed candidate");
    const prefix = "/build/" + build.asset_version;
    assert.match(build.asset_version, /^[a-f0-9]{64}$/);
    assert.equal(await page.locator('meta[name="findfix-build"]').getAttribute("content"), build.build_sha);
    const workerURL = cfg.origin + prefix + "/sw.js";
    const hasController = url => navigator.serviceWorker.controller?.scriptURL === url;
    try {
      await page.waitForFunction(hasController, workerURL, { timeout: 30000 });
    } catch (error) {
      const state = await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        return {
          controller: navigator.serviceWorker.controller?.scriptURL,
          active: registration?.active?.scriptURL,
          waiting: registration?.waiting?.scriptURL,
          installing: registration?.installing?.scriptURL,
          shellCaches: (await caches.keys()).filter(key => key.startsWith("findfix-shell-")),
        };
      });
      console.error("Service Worker handoff state", state);
      throw error;
    }
    // SYS02-PX-CLOSURE: the step rows are collapsed by default; their presence (with a status) still proves the new guide rendered.
    await page.locator(".setup-guide [data-setup-status]").last().waitFor({ state: "attached" });
    await page.getByRole("button", { name: /บัญชีของฉัน|เมนูโปรไฟล์/ }).filter({ visible: true }).click();
    assert.equal(await page.locator(".build-version code").textContent(), build.build_sha);
    await page.keyboard.press("Escape");
    await page.waitForFunction(async cache => {
      const keys = await caches.keys();
      return keys.includes(cache) && !keys.includes("findfix-shell-v4");
    }, "findfix-shell-" + build.asset_version);
    assert.deepEqual(await context.cookies(), cookies);
    const after = await (await context.request.get(cfg.origin + "/api/session")).json();
    assert.deepEqual([after.tenant_id, after.user_id], [before.tenant_id, before.user_id]);
    assert.equal(await page.evaluate(() => localStorage.getItem("synthetic-prior-preference")), "preserved");

    const resources = await page.evaluate(() => performance.getEntriesByType("resource").map(r => new URL(r.name).pathname));
    const scripts = resources.filter(p => /\.(?:js|css)$/.test(p) && !p.endsWith("/sw.js"));
    assert.ok(scripts.length > 15);
    assert.ok(scripts.every(p => p.startsWith(prefix + "/")), JSON.stringify(scripts));
    for (const name of ["styles.css", "release-boot.js", "app.js", "workspace.js", "business-setup.js"]) {
      const asset = await context.request.get(cfg.origin + prefix + "/" + name);
      assert.equal(asset.status(), 200);
      assert.match(asset.headers()["cache-control"], /immutable/);
    }
    assert.equal((await context.request.get(cfg.origin + prefix + "/platform.html")).status(), 404);
    const sw = await context.request.get(cfg.origin + "/sw.js");
    assert.equal(sw.headers()["cache-control"], "no-store");
    const versionedWorker = await context.request.get(cfg.origin + prefix + "/sw.js");
    assert.equal(versionedWorker.headers()["service-worker-allowed"], "/");
    assert.equal(await sw.text(), (await versionedWorker.text()) + "\n// Legacy update URL\n");
    await page.reload();
    await page.locator(".setup-guide [data-setup-status]").last().waitFor({ state: "attached" });
    assert.equal(await page.locator('meta[name="findfix-build"]').getAttribute("content"), build.build_sha);
    await page.waitForFunction(hasController, workerURL, { timeout: 30000 });
    assert.deepEqual(await context.cookies(), cookies);
    assert.equal(await page.evaluate(() => localStorage.getItem("synthetic-prior-preference")), "preserved");
    if (process.env.FF_EVIDENCE_DIR) {
      fs.mkdirSync(process.env.FF_EVIDENCE_DIR, { recursive: true });
      await page.screenshot({ path: path.join(process.env.FF_EVIDENCE_DIR, "browser-updated.png") });
    }
    console.log("PASS old browser cache and active v4 worker →", build.build_sha,
      "with versioned module/CSS graph, preserved cookie, tenant and local storage");
  } finally {
    await context.close();
    await new Promise(r => server.close(r));
    await db.pool.end();
  }
}).catch(e => { console.error(e.stack); process.exitCode = 1; });
