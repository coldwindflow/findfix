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

    await t.test("R3 profile menu: own businesses only; switching re-verifies the password, revokes the old session, isolation follows", async () => {
      await admin.query("DELETE FROM auth_limits"); // per-IP sign-up budget used up by the concurrency case above
      const mail = `r3-${tag}@example.test`;
      const own = await reg(mail, "R3 Shop One");
      const other = await reg(`r3-other-${tag}@example.test`, "R3 Other Owner");
      const inv = await h.request("POST", "/api/invitations", { email: mail, role: "technician" }, sess(other), { "Idempotency-Key": randomUUID() });
      assert.equal((await h.request("POST", "/api/invitations/accept", { token: new URL(inv.data.invitation_url).hash.slice(8), name: "ผู้ทดสอบ", password: PW })).status, 201);
      const stranger = await reg(`r3-stranger-${tag}@example.test`, "R3 Stranger");
      const strangerSlug = (await h.request("GET", "/api/session", undefined, sess(stranger))).data.slug;
      const S = sess(await h.request("POST", "/api/login", { email: mail, password: PW, slug: (await h.request("GET", "/api/session", undefined, sess(own))).data.slug }));
      const list = await h.request("GET", "/api/session/businesses", undefined, S);
      assert.equal(list.status, 200, JSON.stringify(list.data));
      assert.deepEqual(list.data.businesses.map((x) => [x.name, x.role, x.current]).sort(), [["R3 Other Owner", "technician", false], ["R3 Shop One", "owner", true]]);
      assert.ok(!JSON.stringify(list.data).includes("R3 Stranger") && !JSON.stringify(list.data).includes("password"), "only the account's own memberships, no secrets");
      assert.equal(list.data.can_add_business, true);
      const target = list.data.businesses.find((x) => !x.current).slug;
      const sw = (body) => h.request("POST", "/api/session/switch", body, S);
      assert.equal((await sw({ slug: target, password: "wrong-password-xyz" })).status, 401, "wrong password");
      assert.equal((await sw({ slug: strangerSlug, password: PW })).status, 401, "a business the account is not a member of");
      assert.equal((await h.request("GET", "/api/session", undefined, S)).status, 200, "a failed switch keeps the current session");
      const ok = await sw({ slug: target, password: PW });
      assert.equal(ok.status, 201, JSON.stringify(ok.data));
      assert.equal((await h.request("GET", "/api/session", undefined, S)).status, 401, "the old session is revoked");
      assert.equal((await sw({ slug: target, password: PW })).status, 401, "a replay with the old session is refused");
      const T = sess(ok);
      const me = (await h.request("GET", "/api/session", undefined, T)).data;
      assert.deepEqual([me.slug, me.role, me.tenant_id], [target, "technician", other.data.tenant_id]);
      assert.equal((await h.request("POST", "/api/session/switch", { slug: target, password: PW }, { cookie: T.cookie })).status, 403, "CSRF still required");
    });

    await t.test("R3 add business from an existing account: password re-verified, separate tenant/plan/members/data, no duplicates", async () => {
      await admin.query("DELETE FROM auth_limits");
      const mail = `r3-add-${tag}@example.test`;
      const first = await reg(mail, "Add First");
      const S = sess(first);
      const firstCustomer = await h.request("POST", "/api/customers", { name: `ลูกค้าเดิม ${tag}`, phone: "000-002-0002" }, S, { "Idempotency-Key": randomUUID() });
      assert.ok([200, 201].includes(firstCustomer.status), JSON.stringify([firstCustomer.status, firstCustomer.data]));
      const add = (body, s = S) => h.request("POST", "/api/session/businesses", body, s, { "Idempotency-Key": randomUUID() });
      const tenantsBefore = (await admin.query("SELECT count(*)::int n FROM tenants")).rows[0].n;
      assert.equal((await add({ tenant_name: "Second Shop", password: "wrong-password-xyz" })).status, 401);
      assert.equal((await add({ password: PW })).status, 400, "a business name is required");
      assert.equal((await admin.query("SELECT count(*)::int n FROM tenants")).rows[0].n, tenantsBefore, "nothing created on failure");
      assert.equal((await h.request("GET", "/api/session", undefined, S)).status, 200, "a failed attempt keeps the session");
      // Double submission (two concurrent requests on the same session): exactly one business is created.
      const both = await Promise.all([add({ tenant_name: "Second Shop", password: PW }), add({ tenant_name: "Second Shop", password: PW })]);
      const codes = both.map((r) => r.status).sort();
      assert.ok(codes[0] === 201 && [401, 409].includes(codes[1]), JSON.stringify(both.map((r) => [r.status, r.data.error])));
      assert.equal((await admin.query("SELECT count(*)::int n FROM tenants")).rows[0].n, tenantsBefore + 1);
      const created = both.find((r) => r.status === 201);
      const N = sess(created);
      const me = (await h.request("GET", "/api/session", undefined, N)).data;
      assert.deepEqual([me.tenant_name, me.role], ["Second Shop", "owner"]);
      assert.match(me.slug, /^second-shop-[0-9a-f]{7}$/, "business code generated by the server");
      assert.notEqual(me.tenant_id, first.data.tenant_id);
      assert.equal((await h.request("GET", "/api/session", undefined, S)).status, 401, "the previous session ended");
      const rows = await admin.query(`SELECT (SELECT count(*)::int FROM memberships WHERE tenant_id=$1) members,
        (SELECT count(*)::int FROM users u JOIN memberships m ON m.user_id=u.id WHERE u.email=$2) memberships,
        (SELECT count(*)::int FROM users WHERE email=$2) users,
        (SELECT count(*)::int FROM audit_log WHERE tenant_id=$1 AND action='tenant.created') audits,
        (SELECT count(*)::int FROM subscriptions WHERE tenant_id=$1) subs_new, (SELECT count(*)::int FROM subscriptions WHERE tenant_id=$3) subs_old`, [me.tenant_id, mail, first.data.tenant_id]);
      assert.deepEqual(rows.rows[0], { members: 1, memberships: 2, users: 1, audits: 1, subs_new: rows.rows[0].subs_old, subs_old: rows.rows[0].subs_old }, "same account, own membership, own subscription (same Free-plan policy), audited");
      const custN = await h.request("GET", "/api/customers", undefined, N);
      assert.equal(custN.status, 200);
      assert.ok(!JSON.stringify(custN.data).includes(`ลูกค้าเดิม ${tag}`), "the first business's customers are not visible in the new one");
      assert.equal((await h.request("GET", `/api/customers/${firstCustomer.data.id}`, undefined, N)).status, 404);
      const list = (await h.request("GET", "/api/session/businesses", undefined, N)).data.businesses;
      assert.deepEqual(list.map((x) => [x.name, x.role, x.current]).sort(), [["Add First", "owner", false], ["Second Shop", "owner", true]]);
    });
    await t.test("R3 security: no session, customer role, deactivated membership and closed business are refused; nothing is created", async () => {
      await admin.query("DELETE FROM auth_limits");
      const tenants = async () => (await admin.query("SELECT count(*)::int n FROM tenants")).rows[0].n;
      const before = await tenants();
      // 1. No session (and a forged cookie): every new endpoint refuses before doing anything.
      for (const s of [{}, { cookie: "ff_session=forged-token-value", csrf: "x" }]) {
        assert.equal((await h.request("GET", "/api/session/businesses", undefined, s)).status, 401);
        assert.equal((await h.request("POST", "/api/session/switch", { slug: "any-shop", password: PW }, s)).status, 401);
        assert.equal((await h.request("POST", "/api/session/businesses", { tenant_name: "Ghost", password: PW }, s, { "Idempotency-Key": randomUUID() })).status, 401);
      }
      assert.equal(await tenants(), before, "no tenant without a session");
      const mail = `r3-sec-${tag}@example.test`;
      const home = await reg(mail, "Sec Home");
      const join = async (owner, role, email = mail) => {
        const inv = await h.request("POST", "/api/invitations", { email, role }, sess(owner), { "Idempotency-Key": randomUUID() });
        assert.equal(inv.status, 201, JSON.stringify(inv.data));
        const acc = await h.request("POST", "/api/invitations/accept", { token: new URL(inv.data.invitation_url).hash.slice(8), name: "ผู้ทดสอบ", password: PW });
        assert.equal(acc.status, 201, JSON.stringify(acc.data));
        return acc;
      };
      const other = await reg(`r3-sec-o-${tag}@example.test`, "Sec Other");
      const closed = await reg(`r3-sec-c-${tag}@example.test`, "Sec Closed");
      await join(other, "technician");
      await join(closed, "dispatcher");
      // 2. Customer role: may list its own businesses but cannot create a tenant.
      const cust = await join(other, "customer", `r3-sec-cust-${tag}@example.test`);
      const C = sess(cust);
      const cl = await h.request("GET", "/api/session/businesses", undefined, C);
      assert.deepEqual([cl.status, cl.data.can_add_business, cl.data.businesses.length], [200, false, 1]);
      const afterSetup = await tenants();
      assert.equal((await h.request("POST", "/api/session/businesses", { tenant_name: "Customer Shop", password: PW }, C, { "Idempotency-Key": randomUUID() })).data.error, "ROLE_FORBIDDEN");
      assert.equal(await tenants(), afterSetup, "a customer cannot create a business");
      assert.equal((await h.request("GET", "/api/session", undefined, C)).status, 200, "the refused request keeps the customer's session");
      const S = sess(home);
      const names = async () => (await h.request("GET", "/api/session/businesses", undefined, S)).data.businesses.map((b) => b.name).sort();
      assert.deepEqual(await names(), ["Sec Closed", "Sec Home", "Sec Other"]);
      const slugOf = async (r) => (await h.request("GET", "/api/session", undefined, sess(r))).data.slug;
      const otherSlug = await slugOf(other), closedSlug = await slugOf(closed);
      // 3. Deactivated membership: gone from the list and cannot be entered, even with the right password.
      const member = (await admin.query("SELECT id FROM users WHERE email=$1", [mail])).rows[0].id;
      assert.equal((await h.request("PATCH", `/api/members/${member}`, { active: false }, sess(other))).status, 200);
      assert.deepEqual(await names(), ["Sec Closed", "Sec Home"]);
      assert.equal((await h.request("POST", "/api/session/switch", { slug: otherSlug, password: PW }, S)).status, 401);
      // 4. Closed business: gone from the list and cannot be entered.
      await admin.query("UPDATE tenants SET status='closed' WHERE id=$1", [closed.data.tenant_id]);
      assert.deepEqual(await names(), ["Sec Home"]);
      assert.equal((await h.request("POST", "/api/session/switch", { slug: closedSlug, password: PW }, S)).status, 401);
      const me = (await h.request("GET", "/api/session", undefined, S)).data;
      assert.deepEqual([me.tenant_name, me.role], ["Sec Home", "owner"], "refused switches keep the current session and tenant");
      assert.equal(await tenants(), afterSetup);
    });

  } finally {
    await admin.end();
    await h.close();
  }
});
