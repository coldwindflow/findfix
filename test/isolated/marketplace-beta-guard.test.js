"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { withTestDatabase } = require("../../scripts/test-database");
const { harness } = require("../integration/helpers");
const { seedMarketplace, PASSWORD, NET } = require("../../scripts/lib/mp-fixture");
const { inspect } = require("../../server/beta-guard");

const book = "/api/consumer/instant/book";
const beta = (betaMaxDbMb, offset) => {
  const port = require("../../server/config").config().port + offset;
  return { mode: "staging", publicBeta: true, syntheticOnly: true, betaMaxDbMb, port, origin: "http://127.0.0.1:" + port };
};

test("single Marketplace booking verifies a genuine numeric-run quote under the public Beta guard", () => withTestDatabase(async ({ ownerUrl }) => {
  const admin = new Client({ connectionString: ownerUrl });
  await admin.connect();
  let h = await harness();
  const req = (m, p, b, s, hdr) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...hdr });
  try {
    const fx = await seedMarketplace({ req, admin, tag: "guard" });
    const { tenant, slug } = fx.providers.find(p => p.key === "p1");
    // Fixed catalogue inputs produce the same genuine SHA-256 regardless of tenant IDs or test date.
    const id = "aaabbbcc-dddd-4eee-8fff-aaaaaaaaaaaa";
    await admin.query("INSERT INTO services(tenant_id,id,name,price_satang,first_min,additional_min) VALUES($1,$2,'Synthetic guard service',60000,60,30)", [tenant.id,id]);
    await admin.query("INSERT INTO technician_services(tenant_id,technician_id,service_id) SELECT tenant_id,id,$2 FROM technicians WHERE tenant_id=$1", [tenant.id,id]);
    await admin.query("INSERT INTO tenant_channels(tenant_id,channel,active,reason) VALUES($1,'MARKETPLACE',true,'synthetic test')", [tenant.id]);
    const published = await req("PUT", "/api/marketplace/services/" + id, { mode: "BOTH", published: true, category_id: fx.categories.aircon }, tenant.owner);
    assert.equal(published.status, 200, published.data.error);
    const r = await req("POST", "/api/network/register", { email: "guard-buyer@example.test", password: PASSWORD, name: "Synthetic buyer", role: "consumer" });
    assert.equal(r.status, 201, r.data.error);
    const buyer = { cookie: r.cookie, csrf: r.data.csrf_token };
    await h.close();
    h = await harness(beta(2048, 1));
    const [service] = (await req("GET", "/api/public/providers/" + slug + "/services")).data.services;
    const date = new Date(Date.now() + 5 * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
    const input = { provider_slug: slug, service: service.id, quantity: 1, date };
    const quote = async quantity => {
      const result = await req("POST", "/api/consumer/instant/availability", { ...input, quantity }, buyer, NET);
      assert.equal(result.status, 201, result.data.error);
      return result.data;
    };
    const av = await quote(1);
    const fp = av.quote_fingerprint;
    assert.equal(fp, "898c64f3999f932fb87c9e15c69f8c4fbb8a264027271691af36210917bfa444");
    assert.equal(inspect({ quote_fingerprint: fp }), "REAL_DATA_NOT_APPROVED", fp);
    const slot = av.slots[0];
    const body = { ...input, minute: slot.minute, after_hours_satang: slot.after_hours_satang, quote_fingerprint: fp,
      contact_name: "Synthetic buyer", contact_phone: "0000000003", address: "Synthetic location" };
    const send = (data, path = book, method = "POST") => req(method, path, data, buyer, NET);
    const denied = async (data, status = 403, error = "REAL_DATA_NOT_APPROVED", path, method) => {
      const response = await send(data, path, method);
      assert.deepEqual([response.status, response.data.error], [status, error], JSON.stringify(data));
    };
    const counts = async () => (await admin.query(`SELECT
      (SELECT count(*) FROM jobs) jobs, (SELECT count(*) FROM allocations) allocations,
      (SELECT count(*) FROM engagements) engagements, (SELECT count(*) FROM service_requests) requests,
      (SELECT count(*) FROM merchant_credit_ledger) ledger`)).rows[0];
    const before = await counts();
    for (const value of [fp.slice(1), fp + "f", fp.toUpperCase(), fp + "\n", "g" + fp.slice(1), [fp],
      { quote_fingerprint: fp }, "buyer@example.invalid", "123456789"]) {
      await denied({ ...body, quote_fingerprint: value });
    }
    for (const extra of [
      { notes: fp }, { contact_phone: "123-456-7890" }, { address: "buyer@example.invalid" },
      { attributes: { quote_fingerprint: fp } }, { extra: [{ notes: "buyer@example.invalid" }] },
      { visits: [{ quote_fingerprint: fp }] }, { config_hash: fp.slice(32) + "0" }, { config_hash: "0812345678" }, { attributes: { config_hash: fp.slice(32) } }, { [fp]: "value" },
    ]) await denied({ ...body, ...extra });
    await denied([body]);
    await denied(body, 403, "REAL_DATA_NOT_APPROVED", book, "PUT");
    for (const path of [book + "/", book + "/extra", "/api/consumer/instant/availability", "/api/consumer/instant/series", "/api/jobs"])
      await denied(body, 403, "REAL_DATA_NOT_APPROVED", path);
    await denied({ ...body, quote_fingerprint: "a".repeat(300001) }, 413, "PAYLOAD_TOO_LARGE");
    await denied({ ...body, quote_fingerprint: "abc" }, 400, "QUOTE_REQUIRED");
    await denied({ ...body, quote_fingerprint: "a".repeat(64) }, 409, "QUOTE_CHANGED");
    const differentQuote = await quote(2);
    assert.notEqual(differentQuote.quote_fingerprint, fp);
    await denied({ ...body, quantity: 2 }, 409, "QUOTE_CHANGED");
    await admin.query("UPDATE services SET price_satang=61000 WHERE tenant_id=$1 AND id=$2", [tenant.id, id]);
    const updated = await quote(1);
    assert.equal(updated.price_satang, 61000);
    assert.notEqual(updated.quote_fingerprint, fp);
    await denied(body, 409, "QUOTE_CHANGED");
    await admin.query("UPDATE services SET price_satang=60000 WHERE tenant_id=$1 AND id=$2", [tenant.id, id]);
    assert.equal((await quote(1)).quote_fingerprint, fp);
    assert.deepEqual(await counts(), before);
    // FF-V5-06: the Marketplace UI also sends the service configuration hash; an exact top-level hash is verified by the handler.
    const result = await send({ ...body, attributes: {}, config_hash: service.config_hash });
    assert.equal(result.status, 201, result.data.error);
    assert.deepEqual([result.data.source, result.data.state, result.data.price_satang], ["MARKETPLACE", "REQUESTED", av.price_satang]);
    const after = await counts();
    assert.equal(Number(after.jobs), Number(before.jobs) + 1);
    const stored = await admin.query("SELECT tenant_id,source,state,price_satang FROM jobs WHERE engagement_id=$1", [result.data.engagement_id]);
    assert.deepEqual(stored.rows, [{ tenant_id: tenant.id, source: "MARKETPLACE", state: "REQUESTED", price_satang: av.price_satang }]);
    assert.equal(after.ledger, before.ledger);
    await h.close();
    h = await harness(beta(1, 2));
    // Start a fresh 300-write window in this disposable database. The guard charges the request before checking capacity.
    await admin.query("DELETE FROM auth_limits");
    for (let i = 0; i < 300; i++) await denied(body, 507, "BETA_CAPACITY_REACHED");
    await denied(body, 429, "TOO_MANY_REQUESTS");
    assert.deepEqual(await counts(), after);
  } finally {
    await h.close();
    await admin.end();
  }
}));
