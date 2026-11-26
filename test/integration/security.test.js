const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");
const { signedContext } = require("../../server/security-context");
test("signed context rejects SQL credential misuse, forged tenant/actor, cross-transaction replay, unrestricted worker access and cross-tenant person collisions", async () => {
  const h = await harness(),
    admin = new Client({
      connectionString: process.env.MIGRATION_DATABASE_URL,
    });
  await admin.connect();
  const req = async (method, path, body, session, status = 201) => {
    const r = await h.request(method, path, body, session, {
      "Idempotency-Key": crypto.randomUUID(),
    });
    assert.equal(r.status, status, JSON.stringify(r.data));
    return r.data;
  };
  try {
    const a = await h.register("secure-a"),
      b = await h.register("secure-b");
    const svcA = await req(
      "POST",
      "/api/services",
      {
        name: "Private service A",
        price_satang: 10000,
        first_min: 60,
        additional_min: 30,
      },
      a,
    );
    const svcB = await req(
      "POST",
      "/api/services",
      {
        name: "Private service B",
        price_satang: 20000,
        first_min: 60,
        additional_min: 30,
      },
      b,
    );
    await assert.rejects(h.db.pool.query("SELECT * FROM authz.context_key"), {
      code: "42501",
    });
    await assert.rejects(
      h.db.pool.query("CREATE TABLE public.forbidden_table(id int)"),
      { code: "42501" },
    );
    await assert.rejects(h.db.pool.query("TRUNCATE customers"), {
      code: "42501",
    });
    await assert.rejects(h.db.pool.query("SET ROLE findfix_authz"), {
      code: "42501",
    });
    await assert.rejects(
      h.db.pool.query(
        "INSERT INTO sessions(token_hash,user_id,tenant_id,csrf_token) VALUES('forged',$1,$2,'forged')",
        [a.user_id, b.tenant_id],
      ),
      { code: "42501" },
    );
    await assert.rejects(
      h.db.pool.query(
        "INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'owner')",
        [b.tenant_id, a.user_id],
      ),
      { code: "42501" },
    );
    assert.equal((await h.db.pool.query("SELECT * FROM users")).rowCount, 0);
    assert.equal((await h.db.pool.query("SELECT * FROM services")).rowCount, 0);
    await h.db.tx(null, async (c) => {
      await c.query(
        "SELECT set_config('app.tenant_id',$1,true),set_config('app.context',$2,true),set_config('app.signature','forged',true)",
        [
          b.tenant_id,
          JSON.stringify({
            tenant: b.tenant_id,
            user: a.user_id,
            kind: "user",
          }),
        ],
      );
      assert.equal((await c.query("SELECT * FROM services")).rowCount, 0);
    });
    await h.tenantTx(a, async (c) =>
      assert.equal((await c.query("SELECT * FROM services")).rowCount, 1),
    );
    await h.tenantTx(a, async (c) => {
      await c.query(
        "CREATE TEMP TABLE memberships(tenant_id uuid,user_id uuid,role text,active boolean) ON COMMIT DROP",
      );
      await c.query(
        "INSERT INTO pg_temp.memberships VALUES($1,$2,'owner',true)",
        [a.tenant_id, b.user_id],
      );
      assert.equal(
        (
          await c.query("SELECT public.same_tenant_member($1) AS allowed", [
            b.user_id,
          ])
        ).rows[0].allowed,
        false,
      );
    });
    await assert.rejects(
      h.tenantTx(a, (c) =>
        c.query("UPDATE tenants SET status='active' WHERE id=$1", [
          a.tenant_id,
        ]),
      ),
      { code: "42501" },
    );
    const signed = await h.tenantTx(
      a,
      async (c) =>
        (
          await c.query(
            "SELECT current_setting('app.context') AS context,current_setting('app.signature') AS signature",
          )
        ).rows[0],
    );
    await h.db.tx(null, async (c) => {
      await c.query(
        "SELECT set_config('app.context',$1,true),set_config('app.signature',$2,true)",
        [signed.context, signed.signature],
      );
      assert.equal((await c.query("SELECT * FROM services")).rowCount, 0);
    });
    await h.tenantTx(a, async (c) => {
      const payload = JSON.parse(
        (await c.query("SELECT current_setting('app.context') AS context"))
          .rows[0].context,
      );
      payload.tenant = b.tenant_id;
      await c.query("SELECT set_config('app.context',$1,true)", [
        JSON.stringify(payload),
      ]);
      assert.equal((await c.query("SELECT * FROM services")).rowCount, 0);
    });
    await assert.rejects(
      h.tenantTx(a, (c) =>
        c.query(
          "INSERT INTO audit_log(tenant_id,actor_id,action) VALUES($1,$2,'forged.actor')",
          [a.tenant_id, b.user_id],
        ),
      ),
      { code: "42501" },
    );
    await h.db.tx(null, async (c) => {
      await signedContext(
        c,
        { tenant_id: a.tenant_id },
        { kind: "system", scope: "offer-expiry" },
      );
      assert.equal((await c.query("SELECT * FROM services")).rowCount, 0);
      assert.equal((await c.query("SELECT * FROM customers")).rowCount, 0);
    });
    // Same authenticated account joins a second synthetic tenant. No private data is shared.
    const shared = await h.invite(a, "technician", "shared-person");
    const mail = (
      await admin.query("SELECT email FROM users WHERE id=$1", [shared.user_id])
    ).rows[0].email;
    const invitation = await req(
      "POST",
      "/api/invitations",
      { email: mail, role: "technician" },
      b,
    );
    const joined = await req(
      "POST",
      "/api/invitations/accept",
      {
        token: new URL(invitation.invitation_url).hash.slice(8),
        name: "Shared synthetic technician",
        password: "Synthetic-password-123",
      },
      {},
    );
    assert.equal(joined.user_id, shared.user_id);
    const profile = {
      user_id: shared.user_id,
      visible: true,
      work_start: 540,
      work_end: 1080,
      work_days: [0, 1, 2, 3, 4, 5, 6],
      max_jobs: 4,
      max_units: null,
    };
    await req(
      "POST",
      "/api/technicians",
      { ...profile, service_ids: [svcA.id] },
      a,
    );
    await req(
      "POST",
      "/api/technicians",
      { ...profile, service_ids: [svcB.id] },
      b,
    );
    async function payload(owner, service) {
      const c = await req(
        "POST",
        "/api/customers",
        { name: "Private synthetic client" },
        owner,
      );
      const s = await req(
        "POST",
        "/api/sites",
        {
          customer_id: c.id,
          name: "Private site",
          address: "Private synthetic address",
        },
        owner,
      );
      return {
        customer_id: c.id,
        site_id: s.id,
        technician_id: shared.user_id,
        date: new Date(Date.now() + 15 * 86400000).toISOString().slice(0, 10),
        minute: 540,
        items: [{ service_id: service.id, quantity: 1 }],
      };
    }
    const pa = await payload(a, svcA),
      pb = await payload(b, svcB);
    const race = await Promise.all([
      h.request("POST", "/api/jobs", pa, a, {
        "Idempotency-Key": crypto.randomUUID(),
      }),
      h.request("POST", "/api/jobs", pb, b, {
        "Idempotency-Key": crypto.randomUUID(),
      }),
    ]);
    assert.equal(race.filter((r) => r.status === 201).length, 1);
    assert.equal(race.filter((r) => r.status === 409).length, 1);
    const winner = race.find((r) => r.status === 201).data,
      loser = winner.tenant_id === a.tenant_id ? b : a,
      loserPayload = loser === a ? pa : pb;
    const availability = await req(
      "POST",
      "/api/availability",
      { date: loserPayload.date, items: loserPayload.items },
      loser,
    );
    assert(!availability.slots.some((s) => s.minute === 540));
    assert(!JSON.stringify(availability).includes(winner.id));
    assert.equal(
      (await h.request("GET", `/api/jobs/${winner.id}`, undefined, loser))
        .status,
      404,
    );
  } finally {
    await admin.end();
    await h.close();
  }
});
