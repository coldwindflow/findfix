"use strict";
// M02 Phase D: map-link resolution endpoint, authorization, throttling and the site workflow it feeds.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

test("map links resolve to validated coordinates for authorized roles only and feed site creation", async () => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID() });
  try {
    await admin.query("DELETE FROM auth_limits");
    const owner = await h.register("maps");
    const tech = await h.invite(owner, "technician", "mt");
    const login = await h.invite(owner, "customer", "mc");
    const resolve = (url, session = owner) => req("POST", "/api/map-links/resolve", { url }, session);

    const good = await resolve("https://www.google.com/maps/place/X/@13.7563,100.5018,15z");
    assert.deepEqual([good.status, good.data], [201, { lat: 13.7563, lng: 100.5018, provider: "google" }]);
    assert.equal((await resolve("13.75, 100.5", login)).status, 201, "customers may resolve links for their own sites");
    assert.equal((await resolve("https://maps.app.goo.gl/abc")).data.error, "SHORT_LINK_NOT_SUPPORTED");
    for (const url of ["http://169.254.169.254/latest/meta-data", "https://localhost/maps/@1,1,1z", "https://evil.example/maps/@13.7,100.5,15z"])
      assert.equal((await resolve(url)).status, 400, url);
    assert.equal((await resolve("https://www.google.com/maps/dir/A/B")).data.error, "COORDINATES_NOT_FOUND");
    assert.equal((await req("POST", "/api/map-links/resolve", { url: "13.7,100.5" }, tech)).status, 403, "technicians are not offered the resolver");
    assert.equal((await h.request("POST", "/api/map-links/resolve", { url: "13.7,100.5" })).status, 401);

    const customer = (await req("POST", "/api/customers", { name: "ลูกค้าทดสอบ" }, owner)).data;
    const site = await req("POST", "/api/sites", { name: "บ้าน", address: "Synthetic", customer_id: customer.id, latitude: good.data.lat, longitude: good.data.lng }, owner);
    assert.equal(site.status, 201);
    assert.deepEqual([Number(site.data.latitude), Number(site.data.longitude)], [13.7563, 100.5018]);
    const manual = await req("POST", "/api/sites", { name: "กรอกเอง", address: "Synthetic", customer_id: customer.id, latitude: 13.7, longitude: 100.5 }, owner);
    assert.equal(manual.status, 201, "manual coordinate entry stays available without any provider");
    assert.equal((await req("POST", "/api/sites", { name: "x", address: "y", customer_id: customer.id, latitude: 95, longitude: 0 }, owner)).data.error, "INVALID_COORDINATES");

    await admin.query("DELETE FROM auth_limits");
    let limited = 0;
    for (let i = 0; i < 65; i++) if ((await resolve("13.7,100.5")).status === 429) limited++;
    assert.ok(limited >= 4, `resolver throttled (${limited})`);
  } finally {
    await h.close();
    await admin.end();
  }
});
