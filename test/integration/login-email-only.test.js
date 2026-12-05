"use strict";
// Sign-in with e-mail + password only. The business code is optional and only disambiguates a person who belongs to several businesses.
const test = require("node:test");
const assert = require("node:assert/strict");
const { Client } = require("pg");
const { harness } = require("./helpers");

const PASSWORD = "Synthetic-password-123";
test("login needs only e-mail and password; several businesses require an explicit choice after the password is verified", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  try {
    await admin.query("DELETE FROM auth_limits");
    const a = await h.register("login-a");
    const b = await h.register("login-b");

    await t.test("single business: e-mail + password opens a session in that business, with and without the code", async () => {
      const bare = await h.request("POST", "/api/login", { email: a.email, password: PASSWORD });
      assert.equal(bare.status, 201);
      assert.ok(bare.cookie?.startsWith("ff_session="));
      const session = await h.request("GET", "/api/session", undefined, { cookie: bare.cookie, csrf: bare.data.csrf_token });
      assert.equal(session.data.slug, a.slug);
      const withCode = await h.request("POST", "/api/login", { email: a.email, password: PASSWORD, slug: a.slug });
      assert.equal(withCode.status, 201);
    });

    await t.test("wrong password and unknown e-mail give the same error and never list businesses", async () => {
      const wrong = await h.request("POST", "/api/login", { email: a.email, password: "Wrong-password-123" });
      const unknown = await h.request("POST", "/api/login", { email: "nobody-login@example.test", password: PASSWORD });
      assert.deepEqual([wrong.status, wrong.data], [401, { error: "INVALID_CREDENTIALS" }]);
      assert.deepEqual([unknown.status, unknown.data], [401, { error: "INVALID_CREDENTIALS" }]);
      assert.equal(wrong.cookie, undefined);
    });

    await t.test("a code for a business the person does not belong to is rejected", async () => {
      const r = await h.request("POST", "/api/login", { email: a.email, password: PASSWORD, slug: b.slug });
      assert.deepEqual([r.status, r.data.error], [401, "INVALID_CREDENTIALS"]);
    });

    // Add account A to business B through a real invitation (existing account: same password required).
    const invitation = await h.request("POST", "/api/invitations", { email: a.email, role: "admin" }, b);
    assert.equal(invitation.status, 201);
    const accepted = await h.request("POST", "/api/invitations/accept", { token: new URL(invitation.data.invitation_url).hash.slice(8), name: "Synthetic owner", password: PASSWORD });
    assert.equal(accepted.status, 201);

    await t.test("two businesses: password verified, no session until one is chosen; only that person's businesses are listed", async () => {
      const r = await h.request("POST", "/api/login", { email: a.email, password: PASSWORD });
      assert.equal(r.status, 200);
      assert.equal(r.cookie, undefined);
      assert.equal(r.data.tenant_selection_required, true);
      assert.deepEqual(r.data.tenants.map((x) => x.slug).sort(), [a.slug, b.slug].sort());
      assert.deepEqual(Object.keys(r.data.tenants[0]).sort(), ["has_logo", "name", "role", "slug"]); // SYS-01 FF-008: the chooser shows the user's role
      for (const x of r.data.tenants) assert.match(x.role, /^(owner|admin|dispatcher|technician|accountant|customer|representative)$/);
      const bad = await h.request("POST", "/api/login", { email: a.email, password: "Wrong-password-123" });
      assert.deepEqual([bad.status, bad.data], [401, { error: "INVALID_CREDENTIALS" }]);
    });

    await t.test("choosing a business opens a session bound to it with the membership role", async () => {
      const r = await h.request("POST", "/api/login", { email: a.email, password: PASSWORD, slug: b.slug });
      assert.equal(r.status, 201);
      const session = await h.request("GET", "/api/session", undefined, { cookie: r.cookie, csrf: r.data.csrf_token });
      assert.equal(session.data.slug, b.slug);
      assert.equal(session.data.role, "admin");
    });

    await t.test("a deactivated membership is not offered or accepted", async () => {
      await admin.query("UPDATE memberships SET active=false WHERE user_id=(SELECT id FROM users WHERE email=$1) AND tenant_id=(SELECT id FROM tenants WHERE slug=$2)", [a.email, b.slug]);
      const r = await h.request("POST", "/api/login", { email: a.email, password: PASSWORD });
      assert.equal(r.status, 201);
      const session = await h.request("GET", "/api/session", undefined, { cookie: r.cookie, csrf: r.data.csrf_token });
      assert.equal(session.data.slug, a.slug);
      const chosen = await h.request("POST", "/api/login", { email: a.email, password: PASSWORD, slug: b.slug });
      assert.equal(chosen.status, 401);
    });
  } finally {
    await admin.end();
    await h.close();
  }
});
