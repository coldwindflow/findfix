"use strict";
// FF-V5-02: Marketplace service listings on SYNTHETIC providers (isolated database). Search by service, tag, category, shop name and username;
// category/region filters; symptom suggestions; only published services of published providers; prices only where the shop states one;
// no invented trust; FindFix Direct and promotions only from owner-set platform settings; public instant booking paused by default.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../integration/helpers");
const { seedMarketplace, PASSWORD, NET } = require("../../scripts/lib/mp-fixture");

test("marketplace listings: search, filters, tags, trust, direct/promoted, instant paused", async (t) => {
  delete process.env.FINDFIX_PUBLIC_INSTANT_BOOKING;
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s, hdr = {}) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...hdr });
  const ok = async (m, p, b, s, st = 201, hdr = {}) => { const r = await req(m, p, b, s, hdr); assert.equal(r.status, st, `${m} ${p} ${JSON.stringify(r.data)}`); return r.data; };
  const list = async (qs = "") => { const r = await h.request("GET", `/api/public/marketplace/listings${qs}`); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
  const priorSettings = (await admin.query("SELECT key,value FROM platform_settings WHERE key IN ('marketplace_findfix_direct','marketplace_promotions')")).rows;
  try {
    await admin.query("DELETE FROM auth_limits");
    const fx = await seedMarketplace({ req, admin, tag: "mls", second: true });
    const P1 = fx.providers.find((p) => p.key === "p1"), P6 = fx.providers.find((p) => p.key === "p6");
    const code = async (id) => (await admin.query("SELECT code FROM service_categories WHERE id=$1", [id])).rows[0].code;
    const aircon = await code(fx.categories.aircon), plumbing = await code(fx.categories.plumbing);

    await t.test("only published services appear; tags are validated and searchable", async () => {
      const before = await list();
      assert.equal(before.open, true);
      assert.equal(before.items.filter((i) => [P1.slug, P6.slug].includes(i.provider.slug)).length, 0, "nothing is listed before the shop publishes a service");
      assert.equal((await req("PUT", `/api/marketplace/services/${P1.tenant.service.id}`, { mode: "REQUEST_QUOTATION", published: true, category_id: fx.categories.aircon, tags: ["x".repeat(31)] }, P1.tenant.owner)).data.error, "INVALID_TAGS");
      assert.equal((await req("PUT", `/api/marketplace/services/${P1.tenant.service.id}`, { mode: "REQUEST_QUOTATION", published: true, category_id: fx.categories.aircon, tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }, P1.tenant.owner)).data.error, "INVALID_TAGS");
      const saved = await ok("PUT", `/api/marketplace/services/${P1.tenant.service.id}`, { mode: "REQUEST_QUOTATION", published: true, category_id: fx.categories.aircon, headline: "ล้างแอร์ผนังถึงบ้าน", tags: ["แอร์ไม่เย็น", " น้ำแอร์หยด ", "แอร์ไม่เย็น"], price_kind: "STARTING" }, P1.tenant.owner, 200);
      assert.deepEqual(saved.tags, ["แอร์ไม่เย็น", "น้ำแอร์หยด"], "trimmed and de-duplicated");
      await ok("PUT", `/api/marketplace/services/${P6.tenant.service.id}`, { mode: "REQUEST_QUOTATION", published: true, category_id: fx.categories.aircon, price_kind: "QUOTE_ONLY" }, P6.tenant.owner, 200);
      const cfg = await ok("GET", "/api/marketplace/services", undefined, P1.tenant.owner, 200);
      assert.deepEqual(cfg.services[0].tags, ["แอร์ไม่เย็น", "น้ำแอร์หยด"]);
      const all = (await list()).items.filter((i) => [P1.slug, P6.slug].includes(i.provider.slug));
      assert.equal(all.length, 2);
      const one = all.find((i) => i.provider.slug === P1.slug);
      assert.deepEqual([one.name, one.price_satang, one.price_kind, one.category_code, one.tags], ["ล้างแอร์", 60000, "STARTING", aircon, ["แอร์ไม่เย็น", "น้ำแอร์หยด"]]);
      assert.equal(all.find((i) => i.provider.slug === P6.slug).price_satang, null, "QUOTE_ONLY never states a price");
      assert.ok(!JSON.stringify(all).includes(P1.tenant.service.id) && !JSON.stringify(all).includes(P1.tenant.id), "no internal ids");
    });

    await t.test("search matches service, tag, shop name, username and headline; filters narrow; symptom suggestions add categories", async () => {
      const slugs = async (qs) => (await list(qs)).items.map((i) => i.provider.slug).filter((s) => [P1.slug, P6.slug].includes(s));
      assert.deepEqual(await slugs(`?q=${encodeURIComponent("น้ำแอร์หยด")}`), [P1.slug], "by tag");
      assert.deepEqual(await slugs(`?q=${encodeURIComponent("แอร์เย็นฉ่ำ")}`), [P6.slug], "by shop name");
      assert.deepEqual(await slugs(`?q=${encodeURIComponent(P1.slug)}`), [P1.slug], "by username");
      assert.deepEqual((await slugs(`?q=${encodeURIComponent("ล้างแอร์")}`)).sort(), [P1.slug, P6.slug].sort(), "by service name");
      assert.deepEqual(await slugs(`?q=${encodeURIComponent("ไม่มีบริการนี้แน่นอน")}`), [], "no match, no padding");
      assert.deepEqual((await slugs(`?q=${encodeURIComponent("ไม่มีบริการนี้แน่นอน")}&suggested=${aircon}`)).sort(), [P1.slug, P6.slug].sort(), "a symptom search includes the suggested category");
      assert.deepEqual(await slugs(`?category=${plumbing}`), [], "category filter");
      assert.deepEqual(await slugs("?q=%25"), [], "LIKE wildcards are literal");
      const regions = new Set((await list()).items.filter((i) => i.provider.slug === P1.slug).flatMap((i) => i.provider.regions));
      const outside = ["phuket", "chiang-mai", "songkhla"].find((r) => !regions.has(r));
      assert.deepEqual(await slugs(`?region=${outside}`), [], "region filter");
      assert.ok((await slugs(`?region=${[...regions][0]}`)).includes(P1.slug));
    });

    await t.test("trust is real only: test data never verified, no reviews invented; direct and promoted only from platform settings", async () => {
      const items = (await list()).items.filter((i) => [P1.slug, P6.slug].includes(i.provider.slug));
      for (const i of items) assert.equal(i.provider.reviews ?? null, null, "no reviews without published reviews");
      assert.ok(items.every((i) => i.direct === false && i.promoted === false), "nothing is FindFix Direct or promoted by default");
      await admin.query("INSERT INTO platform_settings(key,value) VALUES('marketplace_findfix_direct',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify([P6.slug])]);
      await admin.query("INSERT INTO platform_settings(key,value) VALUES('marketplace_promotions',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify([{ slug: P1.slug, until: "2099-01-01" }, { slug: P6.slug, until: "2000-01-01" }])]);
      const after = (await list()).items.filter((i) => [P1.slug, P6.slug].includes(i.provider.slug));
      assert.deepEqual(after.map((i) => [i.provider.slug, i.direct, i.promoted]).sort(), [[P1.slug, false, true], [P6.slug, true, false]].sort(), "an expired promotion is not shown");
      await admin.query("UPDATE platform_settings SET value='false' WHERE key='public_directory_active'");
      assert.deepEqual([(await list()).open, (await list()).items.length], [false, 0], "closed directory lists nothing");
      await admin.query("UPDATE platform_settings SET value='true' WHERE key='public_directory_active'");
    });

    await t.test("public booking is a shop-confirmed request (FF-V5-03); the operations switch closes the public path", async () => {
      await ok("PUT", `/api/marketplace/services/${P1.tenant.service.id}`, { mode: "BOTH", published: true, category_id: fx.categories.aircon, price_kind: "STARTING" }, P1.tenant.owner, 200);
      await admin.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'MARKETPLACE',true,'synthetic test configuration') ON CONFLICT DO NOTHING", [P1.tenant.id]);
      const pub = (await h.request("GET", `/api/public/providers/${P1.slug}/services`)).data;
      assert.deepEqual([pub.instant_booking, pub.services[0].instant_available], [true, true], "open: every booking it creates is a request the shop confirms");
      process.env.FINDFIX_PUBLIC_BOOKING = "closed";
      const closed = (await h.request("GET", `/api/public/providers/${P1.slug}/services`)).data;
      assert.deepEqual([closed.instant_booking, closed.services[0].instant_available], [false, false]);
      await admin.query("DELETE FROM auth_limits");
      const c = await req("POST", "/api/network/register", { email: `mls-c1-${randomUUID().slice(0, 6)}@example.test`, password: PASSWORD, name: "ลูกค้า", role: "consumer" });
      const consumer = { cookie: c.cookie, csrf: c.data.csrf_token };
      const r = await req("POST", "/api/consumer/instant/availability", { provider_slug: P1.slug, service: pub.services[0].id, date: new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10), quantity: 1 }, consumer, NET);
      assert.deepEqual([r.status, r.data.error], [409, "INSTANT_NOT_AVAILABLE"], "closed by the operations switch");
      delete process.env.FINDFIX_PUBLIC_BOOKING;
      assert.equal((await h.request("GET", `/api/public/providers/${P1.slug}/services`)).data.services[0].instant_available, true);
    });
  } finally {
    delete process.env.FINDFIX_PUBLIC_INSTANT_BOOKING;
    await admin.query("DELETE FROM platform_settings WHERE key IN ('marketplace_findfix_direct','marketplace_promotions')");
    for (const s of priorSettings) await admin.query("INSERT INTO platform_settings(key,value) VALUES($1,$2)", [s.key, JSON.stringify(s.value)]);
    await admin.end(); await h.close();
  }
});
