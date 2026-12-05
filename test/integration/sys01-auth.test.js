"use strict";
// SYS-01 (FF-002, FF-008): server-generated business codes (also under concurrent registration), existing codes untouched, the business
// list after sign-in carries the user's role, and switching business re-establishes the tenant context (isolation holds; the old session dies).
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

const PW = "Synthetic-password-123";
const SLUG = /^[a-z0-9][a-z0-9-]{2,49}$/;

test("SYS-01 business code and business switching", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const tag = randomUUID().slice(0, 8);
  const reg = (email, tenant_name, extra = {}) => h.request("POST", "/api/register", { email, password: PW, name: "ผู้ทดสอบ", tenant_name, ...extra }, {}, { "Idempotency-Key": randomUUID() });
  const sess = (r) => ({ cookie: r.cookie, csrf: r.data.csrf_token });
  try {
    await admin.query("DELETE FROM auth_limits");

    await t.test("no business code in the request: the server generates a valid, unique one (Thai or Latin name, never a phone number)", async () => {
      const thai = await reg(`th-${tag}@example.test`, "ร้านแอร์บ้านสุข 0812345678");
      const latin = await reg(`en-${tag}@example.test`, "Cool Clean Service");
      assert.deepEqual([thai.status, latin.status], [201, 201], JSON.stringify([thai.data, latin.data]));
      const s1 = (await h.request("GET", "/api/session", undefined, sess(thai))).data.slug;
      const s2 = (await h.request("GET", "/api/session", undefined, sess(latin))).data.slug;
      assert.match(s1, SLUG); assert.match(s2, SLUG);
      assert.match(s1, /^shop-[0-9a-f]{7}$/, "a Thai name gives a neutral code");
      assert.doesNotMatch(s1, /0812345678/, "digits in the name never become the code");
      assert.match(s2, /^cool-clean-service-[0-9a-f]{7}$/);
    });

    await t.test("concurrent registrations with the same business name all succeed with distinct codes", async () => {
      const results = await Promise.all(Array.from({ length: 20 }, (_, i) => reg(`c${i}-${tag}@example.test`, "Same Name Shop")));
      assert.deepEqual(results.map((r) => r.status), Array(20).fill(201), JSON.stringify(results.find((r) => r.status !== 201)?.data));
      const slugs = (await admin.query("SELECT t.slug FROM tenants t JOIN memberships m ON m.tenant_id=t.id JOIN users u ON u.id=m.user_id WHERE u.email LIKE $1", [`c%-${tag}@example.test`])).rows.map((r) => r.slug);
      assert.equal(new Set(slugs).size, 20);
      for (const s of slugs) assert.match(s, /^same-name-shop-[0-9a-f]{7}$/);
    });

    await t.test("a supplied business code still works, is validated, and stays unique; existing codes are never changed", async () => {
      const before = (await admin.query("SELECT id,slug FROM tenants ORDER BY id")).rows;
      const own = await reg(`own-${tag}@example.test`, "Own Code", { slug: `own-${tag}` });
      assert.equal(own.status, 201);
      assert.equal((await reg(`bad-${tag}@example.test`, "Bad", { slug: "AB" })).data.error, "INVALID_SLUG");
      assert.equal((await reg(`dup-${tag}@example.test`, "Dup", { slug: `own-${tag}` })).data.error, "ALREADY_EXISTS");
      const after = new Map((await admin.query("SELECT id,slug FROM tenants")).rows.map((r) => [r.id, r.slug]));
      for (const r of before) assert.equal(after.get(r.id), r.slug, "an existing business code changed");
    });

    await t.test("several businesses: the list (after the password) carries name, code and role; one business signs in directly", async () => {
      const a = await reg(`multi-${tag}@example.test`, "Business A");
      const b = await reg(`b-owner-${tag}@example.test`, "Business B");
      const inv = await h.request("POST", "/api/invitations", { email: `multi-${tag}@example.test`, role: "dispatcher" }, sess(b), { "Idempotency-Key": randomUUID() });
      assert.equal(inv.status, 201);
      const acc = await h.request("POST", "/api/invitations/accept", { token: new URL(inv.data.invitation_url).hash.slice(8), name: "ผู้ทดสอบ", password: PW });
      assert.equal(acc.status, 201, JSON.stringify(acc.data));
      const wrong = await h.request("POST", "/api/login", { email: `multi-${tag}@example.test`, password: "wrong-password-xyz" });
      assert.equal(wrong.status, 401, "no business list without the password");
      const list = await h.request("POST", "/api/login", { email: `multi-${tag}@example.test`, password: PW });
      assert.equal(list.data.tenant_selection_required, true);
      assert.deepEqual(list.data.tenants.map((x) => x.role).sort(), ["dispatcher", "owner"]);
      for (const x of list.data.tenants) assert.match(x.slug, SLUG);
      const single = await h.request("POST", "/api/login", { email: `b-owner-${tag}@example.test`, password: PW });
      assert.equal(single.status, 201, "a single business signs in directly");

      // Switching: sign out (the old session is revoked), sign in to the other business; the tenant context and isolation follow.
      const sa = await h.request("POST", "/api/login", { email: `multi-${tag}@example.test`, password: PW, slug: list.data.tenants.find((x) => x.role === "owner").slug });
      const A = sess(sa);
      const cust = await h.request("POST", "/api/customers", { name: `ลูกค้า A ${tag}`, phone: "000-001-0001" }, A, { "Idempotency-Key": randomUUID() });
      assert.ok([200, 201].includes(cust.status), JSON.stringify(cust.data));
      assert.equal((await h.request("GET", "/api/session", undefined, A)).data.role, "owner");
      assert.ok((await h.request("POST", "/api/logout", {}, A)).status < 300, "sign-out succeeds");
      assert.equal((await h.request("GET", "/api/session", undefined, A)).status, 401, "the previous session is revoked on switch");
      const sb = await h.request("POST", "/api/login", { email: `multi-${tag}@example.test`, password: PW, slug: list.data.tenants.find((x) => x.role === "dispatcher").slug });
      const B = sess(sb);
      const me = (await h.request("GET", "/api/session", undefined, B)).data;
      assert.deepEqual([me.role, me.tenant_id], ["dispatcher", b.data.tenant_id]);
      const custB = await h.request("GET", "/api/customers", undefined, B);
      assert.equal(custB.status, 200);
      assert.ok(!JSON.stringify(custB.data).includes(`ลูกค้า A ${tag}`), "business A's customer is not visible after switching to B");
      assert.equal((await h.request("GET", `/api/customers/${cust.data.id}`, undefined, B)).status, 404);
      assert.equal(a.status, 201);
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
