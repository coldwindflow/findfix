"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { signedContext, withEvent } = require("../../server/security-context");

test("runtime authorization boundaries and nested signed event lifetime", async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const previousCredit = process.env.FINDFIX_SYNTHETIC_CREDIT;
  try {
    delete process.env.FINDFIX_SYNTHETIC_CREDIT;
    assert.equal((await client.query("SELECT current_user")).rows[0].current_user, "findfix_app");
    await assert.rejects(withEvent(client, "network", () => assert.fail("event ran")), /verified signing context/);
    const id = randomUUID();
    for (const [sql, error] of [
      ["SELECT platform_set_tenant_status($1,'active','fixture')", "PLATFORM_FORBIDDEN"],
      ["SELECT platform_set_channel($1,'MARKETPLACE',true,'fixture')", "PLATFORM_FORBIDDEN"],
      ["SELECT platform_set_tax_approval($1,true,'fixture')", "PLATFORM_FORBIDDEN"],
      ["SELECT network_sync_request($1)", "NETWORK_PARTY_REQUIRED"],
      ["SELECT network_transfer_award_released($1)", "NETWORK_PARTY_REQUIRED"],
      ["SELECT cdp_eligible($1,'MARKETING','EMAIL')", "CDP_FORBIDDEN"],
    ]) await assert.rejects(client.query(sql, [id]), { code: "42501", message: error });
    await client.query("BEGIN");
    await signedContext(client, {});
    const context = async () => (await client.query("SELECT request_context() AS value")).rows[0].value;
    const base = await context();
    await withEvent(client, "network", async () => {
      assert.deepEqual(await context(), { ...base, event: "network" });
      await withEvent(client, "nested", async () => assert.deepEqual(await context(), { ...base, event: "nested" }));
      assert.deepEqual(await context(), { ...base, event: "network" });
    });
    assert.deepEqual(await context(), base);
    process.env.FINDFIX_SYNTHETIC_CREDIT = "true";
    await withEvent(client, "network", async () => {
      const creditContext = { ...base, event: "network", synthetic_credit: true };
      assert.deepEqual(await context(), creditContext);
      await withEvent(client, "nested", async () => assert.deepEqual(await context(), { ...base, event: "nested" }));
      assert.deepEqual(await context(), creditContext);
    });
    assert.deepEqual(await context(), base);
  } finally {
    if (previousCredit === undefined) delete process.env.FINDFIX_SYNTHETIC_CREDIT;
    else process.env.FINDFIX_SYNTHETIC_CREDIT = previousCredit;
    await client.query("ROLLBACK");
    await client.end();
  }
});
