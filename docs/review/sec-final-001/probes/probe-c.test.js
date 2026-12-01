"use strict";
// What can a holder of the application DB credentials AND the context signing key (= a compromised N0 edge process, which needs both) read by minting contexts?
const test = require("node:test");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../integration/helpers");
const { signedContext } = require("../../server/security-context");
test("probe C2", async () => {
  const h = await harness(); const out = [];
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL }); await admin.connect();
  try {
    const A = await h.register("rvca"), B = await h.register("rvcb");
    const R = (m, p, b, s) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID() });
    for (const t of [A, B]) { await R("POST", "/api/customers", { name: "Cust " + t.tenant_id.slice(0, 4), phone: "0811111111", email: "c@example.test" }, t); await R("POST", "/api/booking-controls", {}, t).catch(() => {}); }
    await admin.query("INSERT INTO notifications(tenant_id,channel,address,subject,body,status,kind,idempotency_key) SELECT id,'EMAIL','victim@example.test','s','secret body','QUEUED','test',gen_random_uuid()::text FROM tenants").catch((e) => out.push("notification seed: " + e.message.slice(0, 80)));
    const tables = ["users", "sessions", "memberships", "customers", "notifications", "outbox", "offers", "jobs", "documents", "waitlist_entries", "network_sessions", "tenants", "audit_log"];
    const combos = [];
    for (const [kind, scopes] of Object.entries({ user: ["request"], system: ["notify", "offer-expiry", "waitlist", "storefront-signup", "storefront-member", "public_profile", "marketplace-member"], auth: ["login", "register", "session-read", "session-write", "member-write", "invite-user-read"], network: ["network-login", "network-session-read"], platform: ["platform-login", "platform-session-read"] })) for (const s of scopes) combos.push([kind, s]);
    for (const [kind, scope] of combos) {
      const row = {};
      for (const t of tables) {
        const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
        try { await c.query("BEGIN"); await signedContext(c, { tenant_id: A.tenant_id, user_id: A.user_id, session_hash: "x".repeat(64), subject_email: A.email }, { kind, scope }); const n = (await c.query(`SELECT count(*)::int n FROM public."${t}"`)).rows[0].n; if (n) row[t] = n; await c.query("ROLLBACK"); } catch (e) { /* denied */ } finally { await c.end(); }
      }
      out.push(`${kind}/${scope}: ${JSON.stringify(row)}`);
    }
    // can the app role write across tenants with a minted system/notify context?
    const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
    try { await c.query("BEGIN"); await signedContext(c, { tenant_id: B.tenant_id }, { kind: "system", scope: "notify" }); const r = await c.query("SELECT address,body FROM notifications WHERE tenant_id=$1", [B.tenant_id]); out.push("notify ctx for tenant B reads B notifications: " + r.rowCount); await c.query("ROLLBACK"); } catch (e) { out.push("notify cross-tenant err " + e.code); } finally { await c.end(); }
  } finally { console.log("PROBE-OUTPUT\n" + out.join("\n")); await admin.end(); await h.close(); }
});
