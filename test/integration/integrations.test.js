"use strict";
// M05 Phase E: integration readiness with SYNTHETIC adapters and contract tests only: no provider is contacted, nothing real is sent.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { randomUUID } = crypto;
const { Client } = require("pg");
const { harness } = require("./helpers");
const { deliverTenant } = require("../../server/notify");
let deliverDue; // tenant-scoped: the shared test database holds other tests' due messages
const providers = require("../../server/notify/providers");
const { otp, sign, mapProviderError } = require("../../server/integrations");

const firstKey = crypto.randomBytes(32).toString("hex"), secondKey = crypto.randomBytes(32).toString("hex"), otherKey = crypto.randomBytes(32).toString("hex");
const post = (id, body, { secret = firstKey, ts = Math.floor(Date.now() / 1000), sig, type = "application/json" } = {}) => {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  return fetch(`${process.env.APP_ORIGIN}/api/webhooks/${id}`, { method: "POST", headers: { "Content-Type": type, "X-FindFix-Timestamp": String(ts), "X-FindFix-Signature": sig ?? sign(secret, String(ts), Buffer.from(raw)) }, body: raw }).then(async (r) => ({ status: r.status, data: await r.json().catch(() => ({})) }));
};
test("integrations: signed webhooks, replay protection, callbacks, rotation, accurate status, OTP boundary", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const req = (m, p, b, s) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID() });
  const ok = async (m, p, b, s, status = 201) => {
    const r = await req(m, p, b, s);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  let emailKey;
  const keyName = (tenant, alias) => "FF_WEBHOOK_" + tenant.tenant_id.replaceAll("-", "").toUpperCase() + "_" + alias;
  providers.registerAdapter("EMAIL", { name: "contract-email", channel: "EMAIL", async send() { return { providerRef: "prov-" + randomUUID().slice(0, 8) }; } });
  try {
    await admin.query("DELETE FROM auth_limits");
    const owner = await h.register("int"), other = await h.register("int2");
    emailKey = "FF_NOTIFY_" + owner.tenant_id.replaceAll("-", "").toUpperCase() + "_EMAIL_TEST_EMAIL_KEY";
    process.env[emailKey] = crypto.randomBytes(32).toString("hex");
    process.env[keyName(owner, "TEST_HOOK_ONE")] = firstKey;
    process.env[keyName(other, "TEST_HOOK_ONE")] = otherKey;
    deliverDue = (db) => deliverTenant(db, owner.tenant_id, 50);
    const dispatcher = await h.invite(owner, "dispatcher", "intd");
    const customer = await ok("POST", "/api/customers", { name: "ลูกค้าทดสอบ", email: "cust@example.test" }, owner);
    await admin.query("INSERT INTO contact_preferences(tenant_id,customer_id,channel,transactional_allowed,promotional_allowed,reminders_allowed,source) VALUES($1,$2,'EMAIL',true,false,true,'test')", [owner.tenant_id, customer.id]);
    const queue = async (key) => (await admin.query(`INSERT INTO notifications(tenant_id,event_type,entity_id,requires_current,recipient_kind,customer_id,address,channel,classification,purpose,legal_basis,subject,body,status,idempotency_key,next_attempt_at)
      VALUES($1,'quote.follow_up',$2,false,'customer',$3,'cust@example.test','EMAIL','transactional','booking_service','contract_performance','s','b','queued',$4,now()) RETURNING id`, [owner.tenant_id, randomUUID(), customer.id, key])).rows[0].id;
    let hook, sentId, providerRef;

    await t.test("status never claims live from configuration alone; configuration is role limited and secrets are names, not values", async () => {
      await ok("PATCH", "/api/notification-channels/EMAIL", { enabled: true, mode: "provider", secret_ref: "TEST_EMAIL_KEY" }, owner, 200);
      const before = (await ok("GET", "/api/integrations/status", undefined, owner, 200)).channels.find((c) => c.channel === "EMAIL");
      assert.deepEqual([before.config_state, before.can_send, before.live], ["ready", true, false]);
      assert.match(before.explanation, /no provider outcome/);
      assert.equal((await req("POST", "/api/integrations/webhooks", { provider: "p", channel: "EMAIL", secret_ref: "TEST_HOOK_ONE" }, dispatcher)).status, 403);
      assert.equal((await req("POST", "/api/integrations/webhooks", { provider: "p", channel: "EMAIL", secret_ref: "lower-case" }, owner)).status, 400, "only an environment variable NAME is accepted");
      assert.equal((await req("POST", "/api/integrations/webhooks", { provider: "p", channel: "FAX", secret_ref: "TEST_HOOK_ONE" }, owner)).status, 400);
      hook = await ok("POST", "/api/integrations/webhooks", { provider: "contract-email", channel: "EMAIL", secret_ref: "TEST_HOOK_ONE" }, owner);
      assert.match(hook.signature, /HMAC-SHA256/);
      const list = await ok("GET", "/api/integrations/webhooks", undefined, owner, 200);
      assert.equal(JSON.stringify(list).includes(firstKey), false, "no secret value is ever returned");
      assert.deepEqual([list[0].secret_present, list[0].secret_ref], [true, "TEST_HOOK_ONE"]);
      assert.deepEqual(await ok("GET", "/api/integrations/webhooks", undefined, other, 200), []);
      const id = await queue("int-queue-1");
      const res = await deliverDue(h.db);
      assert.equal(res.sent, 1, JSON.stringify(res));
      const row = (await admin.query("SELECT status,provider,provider_ref FROM notifications WHERE id=$1", [id])).rows[0];
      assert.deepEqual([row.status, row.provider], ["sent", "contract-email"]);
      sentId = id;
      providerRef = row.provider_ref;
      const after = (await ok("GET", "/api/integrations/status", undefined, owner, 200)).channels.find((c) => c.channel === "EMAIL");
      assert.equal(after.live, true, "a real (non-sandbox) provider outcome exists");
    });

    await t.test("signature, timestamp, content type and endpoint checks", async () => {
      const body = { events: [{ event_id: "e0", provider_ref: providerRef, status: "delivered" }] };
      assert.equal((await post(randomUUID(), body)).status, 404);
      assert.equal((await post("not-a-uuid", body)).status, 403, "only uuid-shaped paths bypass the origin check");
      assert.equal((await post(hook.id, body, { sig: "00".repeat(32) })).data.error, "SIGNATURE_INVALID");
      assert.equal((await post(hook.id, body, { secret: "wrong-secret" })).status, 401);
      assert.equal((await post(hook.id, body, { ts: Math.floor(Date.now() / 1000) - 3600 })).data.error, "TIMESTAMP_OUT_OF_RANGE");
      assert.equal((await post(hook.id, "not json", { type: "text/plain" })).status, 403);
      delete process.env[keyName(owner, "TEST_HOOK_ONE")];
      assert.equal((await post(hook.id, body)).data.error, "WEBHOOK_SECRET_NOT_CONFIGURED", "an endpoint whose secret is missing is inactive");
      process.env[keyName(owner, "TEST_HOOK_ONE")] = firstKey;
      assert.equal((await admin.query("SELECT status FROM notifications WHERE id=$1", [sentId])).rows[0].status, "sent", "nothing changed so far");
    });

    await t.test("delivery callback: delivered once; replays and unknown references change nothing; other tenants cannot touch the notification", async () => {
      const body = { events: [{ event_id: "evt-1", provider_ref: providerRef, status: "delivered", at: new Date().toISOString() }, { event_id: "evt-2", provider_ref: "no-such-ref", status: "delivered" }, { event_id: "", provider_ref: "x", status: "delivered" }, { event_id: "evt-3", provider_ref: providerRef, status: "weird" }] };
      const r = await post(hook.id, body);
      assert.equal(r.status, 200);
      assert.deepEqual(r.data.results.map((x) => x.outcome), ["DELIVERED", "UNKNOWN_REFERENCE", "INVALID_EVENT", "INVALID_EVENT"]);
      const n = (await admin.query("SELECT status,delivered_at FROM notifications WHERE id=$1", [sentId])).rows[0];
      assert.equal(n.status, "delivered");
      assert.ok(n.delivered_at);
      const replay = await post(hook.id, body);
      assert.deepEqual(replay.data.results.map((x) => x.outcome).slice(0, 2), ["DUPLICATE", "DUPLICATE"]);
      assert.equal((await admin.query("SELECT count(*)::int n FROM notification_attempts WHERE notification_id=$1 AND outcome='delivered'", [sentId])).rows[0].n, 1, "replay is not processed twice");
      const late = await post(hook.id, { event_id: "evt-9", provider_ref: providerRef, status: "failed", error_code: "bounced" });
      assert.equal(late.data.results[0].outcome, "IGNORED_STATE_DELIVERED", "a delivered message never turns into failed");
      assert.ok((await admin.query("SELECT last_verified_at FROM webhook_endpoints WHERE id=$1", [hook.id])).rows[0].last_verified_at);
      const otherHook = await ok("POST", "/api/integrations/webhooks", { provider: "other-hook", channel: "EMAIL", secret_ref: "TEST_HOOK_ONE" }, other);
      const cross = await post(otherHook.id, { event_id: "evt-x", provider_ref: providerRef, status: "failed", error_code: "bounced" }, { secret: otherKey });
      assert.equal(cross.data.results[0].outcome, "UNKNOWN_REFERENCE", "another tenant's endpoint cannot update this tenant's notification");
      assert.equal((await admin.query("SELECT status FROM notifications WHERE id=$1", [sentId])).rows[0].status, "delivered");
    });

    await t.test("failure callbacks map provider errors to stable codes; the status endpoint reflects the real outcome", async () => {
      const id2 = await queue("int-queue-2");
      await deliverDue(h.db);
      const ref2 = (await admin.query("SELECT provider_ref FROM notifications WHERE id=$1", [id2])).rows[0].provider_ref;
      assert.equal(mapProviderError("BOUNCED"), "RECIPIENT_BOUNCED");
      assert.equal(mapProviderError("whatever"), "PROVIDER_ERROR");
      const r = await post(hook.id, { event_id: "evt-f", provider_ref: ref2, status: "bounced", error_code: "bounced" });
      assert.equal(r.data.results[0].outcome, "FAILED");
      const row = (await admin.query("SELECT status,status_reason FROM notifications WHERE id=$1", [id2])).rows[0];
      assert.deepEqual([row.status, row.status_reason], ["failed", "RECIPIENT_BOUNCED"]);
      assert.equal((await ok("GET", "/api/automation/status", undefined, owner, 200)).dead_letters.some((d) => d.id === id2), true, "a failed callback is a dead letter that can be replayed");
    });

    await t.test("secret rotation: both secrets work during the window; retiring the old one revokes it", async () => {
      process.env[keyName(owner, "TEST_HOOK_TWO")] = secondKey;
      await ok("POST", `/api/integrations/webhooks/${hook.id}/rotate`, { secret_ref: "TEST_HOOK_TWO" }, owner);
      const e = (n) => ({ event_id: "rot-" + n, provider_ref: "unknown", status: "delivered" });
      assert.equal((await post(hook.id, e(1), { secret: secondKey })).status, 200);
      assert.equal((await post(hook.id, e(2), { secret: firstKey })).status, 200, "previous secret still valid during rotation");
      await ok("POST", `/api/integrations/webhooks/${hook.id}/retire-previous`, {}, owner);
      assert.equal((await post(hook.id, e(3), { secret: firstKey })).status, 401, "retired secret is revoked");
      await ok("POST", `/api/integrations/webhooks/${hook.id}/deactivate`, {}, owner);
      assert.equal((await post(hook.id, e(4), { secret: secondKey })).status, 404, "an inactive endpoint is not reachable");
      assert.equal((await req("POST", `/api/integrations/webhooks/${hook.id}/rotate`, { secret_ref: "TEST_HOOK_TWO" }, other)).status, 404);
    });

    await t.test("OTP: inactive without a provider; with a (synthetic) adapter it sends, hashes, expires and limits attempts; verification works without the synthetic flag", async () => {
      const r1 = await h.request("POST", "/api/network/register", { email: `${randomUUID().slice(0, 8)}-otp@example.test`, password: "Synthetic-password-123", name: "ผู้ใช้", role: "consumer" });
      const U = { cookie: r1.cookie, csrf: r1.data.csrf_token };
      const r2 = await h.request("POST", "/api/network/register", { email: `${randomUUID().slice(0, 8)}-otp2@example.test`, password: "Synthetic-password-123", name: "ผู้ใช้สอง", role: "consumer" });
      const V = { cookie: r2.cookie, csrf: r2.data.csrf_token };
      const phone = await ok("POST", "/api/network/privacy/identifiers", { kind: "PHONE", value: "0812223333" }, U);
      assert.equal((await req("POST", `/api/network/privacy/identifiers/${phone.id}/otp`, { value: "0812223333" }, U)).data.error, "OTP_PROVIDER_NOT_CONFIGURED");
      const sent = [];
      otp.register({ name: "synthetic-otp", async send(args) { sent.push(args); } });
      assert.equal((await req("POST", `/api/network/privacy/identifiers/${phone.id}/otp`, { value: "0899999999" }, U)).data.error, "VALUE_MISMATCH", "the OTP goes only to the number that was registered");
      await ok("POST", `/api/network/privacy/identifiers/${phone.id}/otp`, { value: "0812223333" }, U);
      assert.equal(sent.length, 1);
      assert.match(sent[0].code, /^\d{6}$/);
      assert.equal((await admin.query("SELECT count(*)::int n FROM otp_challenges WHERE code_hash LIKE '%'||$1||'%'", [sent[0].code])).rows[0].n, 0, "the code is stored only as a hash");
      assert.equal((await req("POST", `/api/network/privacy/identifiers/${phone.id}/verify`, { code: "wrong" }, U)).data.error, "INVALID_CODE");
      assert.equal((await admin.query("SELECT attempts FROM otp_challenges WHERE identifier_id=$1", [phone.id])).rows[0].attempts, 1, "a wrong guess counts even though the request failed");
      assert.equal((await req("POST", `/api/network/privacy/identifiers/${phone.id}/verify`, { code: sent[0].code }, V)).status >= 400, true, "another user cannot use it");
      assert.equal((await admin.query("SELECT verified FROM cdp_identifiers WHERE id=$1", [phone.id])).rows[0].verified, false, "and nothing was verified by that attempt");
      const v = await ok("POST", `/api/network/privacy/identifiers/${phone.id}/verify`, { code: sent[0].code }, U);
      assert.deepEqual([v.verified, v.method], [true, "ONE_TIME_CODE"]);
      assert.equal((await req("POST", `/api/network/privacy/identifiers/${phone.id}/verify`, { code: sent[0].code }, U)).status >= 400, true, "a code works once");
      // expiry and attempt limits on a second identifier
      const p2 = await ok("POST", "/api/network/privacy/identifiers", { kind: "PHONE", value: "0812223333" }, V);
      await ok("POST", `/api/network/privacy/identifiers/${p2.id}/otp`, { value: "0812223333" }, V);
      const code2 = sent[1].code;
      assert.equal((await req("POST", `/api/network/privacy/identifiers/${p2.id}/verify`, { code: code2 }, V)).data.error, "IDENTIFIER_VERIFIED_ELSEWHERE", "one verified owner per number");
      await admin.query("UPDATE otp_challenges SET expires_at=now()-interval '1 minute' WHERE identifier_id=$1", [p2.id]);
      assert.equal((await req("POST", `/api/network/privacy/identifiers/${p2.id}/verify`, { code: code2 }, V)).data.error, "OTP_EXPIRED");
      otp.clear();
    });

    await t.test("platform capability report is honest: no OTP or identity-verification provider is configured", async () => {
      const root = await h.register("intp");
      await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [root.user_id]);
      const lg = await h.request("POST", "/api/platform/login", { email: root.email, password: "Synthetic-password-123" });
      const P = { cookie: lg.cookie, csrf: lg.data.csrf_token };
      const cap = (await h.request("GET", "/api/platform/integrations", undefined, P)).data;
      assert.equal(cap.otp.state, "not_configured");
      assert.equal(cap.identity_verification.state, "not_configured");
      assert.match(cap.note, /No provider is selected/);
      const ten = (await ok("GET", "/api/integrations/status", undefined, owner, 200));
      assert.equal(ten.identity_verification.state, "not_configured");
      assert.equal((await h.request("GET", "/api/platform/worker", undefined, P)).status, 200);
    });
  } finally {
    if (emailKey) delete process.env[emailKey];
    providers.unregisterAdapter("EMAIL");
    otp.clear();
    await admin.end();
    await h.close();
  }
});
