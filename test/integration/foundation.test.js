const test = require("node:test");
const assert = require("node:assert/strict");
const { harness } = require("./helpers");
const { Client } = require("pg");
test("foundation persists sessions; authorizes memberships; rejects CSRF, spoofing, revoked and expired sessions; audit is immutable", async () => {
  const h = await harness();
  const admin = new Client({
    connectionString: process.env.MIGRATION_DATABASE_URL,
  });
  await admin.connect();
  try {
    const a = await h.register("a"),
      b = await h.register("b");
    assert.equal((await h.request("GET", "/api/session")).status, 401);
    assert.equal(
      (await h.request("GET", "/api/session", undefined, a)).data.tenant_id,
      a.tenant_id,
    );
    assert.equal(
      (
        await h.request(
          "POST",
          "/api/invitations",
          { role: "admin", email: "synthetic@example.test" },
          a,
          { "X-CSRF-Token": "wrong" },
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await h.request("POST", "/api/invitations", {}, a, {
          Origin: "https://attacker.test",
        })
      ).status,
      403,
    );
    const tech = await h.invite(a, "technician");
    assert.equal(
      (
        await h.request("GET", "/api/members", undefined, tech, {
          "x-user-role": "owner",
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await h.request(
          "PATCH",
          `/api/members/${tech.user_id}`,
          { active: false },
          b,
        )
      ).status,
      404,
    );
    assert.equal(
      (
        await h.request(
          "PATCH",
          `/api/members/${tech.user_id}`,
          { active: false },
          a,
        )
      ).status,
      200,
    );
    assert.equal(
      (await h.request("GET", "/api/session", undefined, tech)).status,
      401,
    );
    const log = await h.tenantTx(a, (c) =>
      c.query("SELECT * FROM audit_log WHERE tenant_id=$1", [b.tenant_id]),
    );
    assert.equal(log.rowCount, 0);
    await assert.rejects(
      h.tenantTx(a, (c) =>
        c.query("DELETE FROM audit_log WHERE tenant_id=$1", [a.tenant_id]),
      ),
      { code: "42501" },
    );
    await assert.rejects(
      h.tenantTx(a, (c) =>
        c.query(
          "INSERT INTO audit_log(tenant_id,actor_id,action) VALUES($1,$2,'forged')",
          [b.tenant_id, a.user_id],
        ),
      ),
      { code: "42501" },
    );
    const before = (await admin.query("SELECT count(*)::int AS n FROM users"))
      .rows[0].n;
    assert.equal(
      (
        await h.request("POST", "/api/register", {
          email: `rollback-${a.slug}@example.test`,
          password: "Synthetic-password-123",
          name: "Rollback",
          tenant_name: "Duplicate",
          slug: a.slug,
        })
      ).status,
      409,
    );
    assert.equal(
      (await admin.query("SELECT count(*)::int AS n FROM users")).rows[0].n,
      before,
    );
    await admin.query("UPDATE tenants SET status='restricted' WHERE id=$1", [
      a.tenant_id,
    ]);
    assert.equal(
      (
        await h.request(
          "POST",
          "/api/invitations",
          { role: "customer", email: "blocked@example.test" },
          a,
        )
      ).data.error,
      "TENANT_READ_ONLY",
    );
    assert.equal(
      (await h.request("GET", "/api/members", undefined, a)).status,
      200,
    );
    await admin.query(
      "UPDATE sessions SET expires_at=now()-interval '1 second' WHERE tenant_id=$1",
      [b.tenant_id],
    );
    assert.equal(
      (await h.request("GET", "/api/session", undefined, b)).status,
      401,
    );
    assert.equal((await h.request("POST", "/api/logout", {}, a)).status, 201);
    assert.equal(
      (await h.request("GET", "/api/session", undefined, a)).status,
      401,
    );
  } finally {
    await admin.end();
    await h.close();
  }
});
