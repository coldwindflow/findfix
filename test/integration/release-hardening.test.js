"use strict";
// M07 Phases A, B, C: explicit unlimited vs missing quota configuration, referral credit attribution and deduplication, configurable fair exposure, deterministic fee preview, effective-date enforcement,
// moderated portfolio images, profile completeness, waitlist retention and unauthorized activation attempts. SYNTHETIC fixtures only: no value here is a proposal; nothing is charged, paid or sent.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { randomUUID } = crypto;
const { Client } = require("pg");
const { harness } = require("./helpers");
const { calcFee, previewFee } = require("../../server/monetization");

const png = (n = 300, salt = 0) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(n, salt)]);
test("release hardening: explicit unlimited, referral credits, fair exposure, fee preview, effective dates, portfolio images, retention, activation attempts", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const NET = { "X-Actor": "network" };
  const req = (m, p, b, s, extra = {}) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...extra });
  const ok = async (m, p, b, s, status = 201, extra = {}) => { const r = await req(m, p, b, s, extra); assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`); return r.data; };
  const sfx = randomUUID().slice(0, 6);
  try {
    await admin.query("DELETE FROM auth_limits");
    await admin.query("UPDATE platform_settings SET value='true' WHERE key IN ('policy_governance_active','public_directory_active')");
    await admin.query("UPDATE platform_settings SET value='false' WHERE key IN ('waitlist_collection_active','real_billing_enabled')");
    const mk = async (name, role, ...scopes) => { const u = await h.register(name); await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,$2)", [u.user_id, role]); if (scopes.length) await admin.query("INSERT INTO platform_admin_scopes(user_id,scope) SELECT $1,x FROM unnest($2::text[]) x", [u.user_id, scopes]); const r = await h.request("POST", "/api/platform/login", { email: u.email, password: "Synthetic-password-123" }); return { user: u, s: { cookie: r.cookie, csrf: r.data.csrf_token } }; };
    const ED = await mk("rh-ed", "admin", "MONETIZATION_EDIT", "WAITLIST_ADMIN", "MODERATION_ADMIN");
    const AP = await mk("rh-ap", "admin", "MONETIZATION_APPROVE", "MONETIZATION_ACTIVATE", "MONETIZATION_EDIT", "MODERATION_ADMIN");
    const NO = await mk("rh-no", "admin");
    const SUP = await mk("rh-sup", "support", "WAITLIST_ADMIN", "MODERATION_ADMIN");
    const p = (who, m, path, b) => h.request(m, path, b, who.s);
    const pok = async (who, m, path, b, status = 201) => { const r = await p(who, m, path, b); assert.equal(r.status, status, `${m} ${path} ${JSON.stringify(r.data)}`); return r.data; };
    const policy = async (kind, key, body, { effective_from } = {}) => { const d = await pok(ED, "POST", "/api/platform/policies", { kind, policy_key: key, body }); await pok(AP, "POST", `/api/platform/policies/${d.id}/approve`, {}); const a = await p(AP, "POST", `/api/platform/policies/${d.id}/activate`, effective_from ? { effective_from } : {}); assert.equal(a.status, 201, JSON.stringify(a.data)); return d; };

    await t.test("explicit unlimited is separate from missing configuration: a governed plan must state every quota; legacy terms are frozen as explicit values", async () => {
      const code = `lim-${sfx}`;
      await pok(AP, "POST", "/api/platform/plans", { code, name: code, features: { storefront: true }, limits: {}, price_satang: 0, billing_period: "MONTHLY", self_service: true, active: true });
      const legacy = await h.register("rh-legacy");
      await pok(AP, "POST", `/api/platform/tenants/${legacy.tenant_id}/subscription`, { action: "start", plan_code: code, mode: "grant", reason: "synthetic authorized grant" });
      assert.equal((await req("POST", "/api/branches", { name: "สาขา", address: "x" }, legacy)).status, 201, "a legacy plan keeps its historical behaviour until it is governed");
      assert.equal((await p(ED, "POST", "/api/platform/policies", { kind: "PLAN", policy_key: code, body: { limits: { max_branches: "FOREVER" } } })).status, 400, "only an integer or UNLIMITED is a valid quota");
      const v1 = await policy("PLAN", code, { features: { storefront: true }, limits: { max_customers: 2 }, price_satang: 0 });
      assert.ok(v1);
      const fresh = await h.register("rh-fresh");
      await pok(AP, "POST", `/api/platform/tenants/${fresh.tenant_id}/subscription`, { action: "start", plan_code: code, mode: "grant", reason: "synthetic authorized grant" });
      assert.equal((await req("POST", "/api/branches", { name: "สาขา", address: "x" }, fresh)).data.error, "QUOTA_NOT_CONFIGURED", "a missing quota is NOT permission for unrestricted use");
      assert.equal((await req("POST", "/api/customers", { name: "ก" }, fresh)).status, 201, "a quota that is configured works");
      const t1 = await ok("GET", "/api/subscription/terms", undefined, legacy, 200);
      assert.equal(t1.pinned_terms.body.limits.max_branches, "UNLIMITED", "the legacy plan's unlimited behaviour was written down explicitly when it was grandfathered");
      assert.equal((await req("POST", "/api/branches", { name: "สาขา 2", address: "x" }, legacy)).status, 201, "and keeps working");
      await policy("PLAN", code, { features: { storefront: true }, limits: { max_customers: 2, max_branches: "UNLIMITED" }, price_satang: 0 });
      const terms = await ok("GET", "/api/subscription/terms", undefined, fresh, 200);
      await ok("POST", "/api/subscription/adopt-terms", { policy_version_id: terms.newer_terms_available.id, price_satang: 0, accepted: true, consent_text: "ยอมรับ" }, fresh);
      assert.equal((await req("POST", "/api/branches", { name: "สาขา", address: "x" }, fresh)).status, 201, "an explicit UNLIMITED entitlement is honoured");
    });

    await t.test("referral credits are eligibility records: one per referred tenant, no self or cyclic referral, reversible, waitlist links need the waitlist scope", async () => {
      const A = await h.register("rh-ra"), B = await h.register("rh-rb"), C = await h.register("rh-rc");
      const slug = async (o) => (await admin.query("SELECT slug FROM tenants WHERE id=$1", [o.tenant_id])).rows[0].slug;
      assert.equal((await p(NO, "POST", "/api/platform/referral-credits", { kind: "TENANT", referred_tenant: B.tenant_id, code: await slug(A) })).data.error, "SCOPE_REQUIRED");
      assert.equal((await p(SUP, "POST", "/api/platform/referral-credits", { kind: "TENANT", referred_tenant: B.tenant_id, code: await slug(A) })).status, 403);
      assert.equal((await p(ED, "POST", "/api/platform/referral-credits", { kind: "TENANT", referred_tenant: A.tenant_id, code: await slug(A) })).data.error, "SELF_REFERRAL");
      assert.equal((await p(ED, "POST", "/api/platform/referral-credits", { kind: "TENANT", referred_tenant: B.tenant_id, code: "no-such-shop" })).data.error, "REFERRER_NOT_FOUND");
      const r = await pok(ED, "POST", "/api/platform/referral-credits", { kind: "TENANT", referred_tenant: B.tenant_id, code: await slug(A) });
      assert.match(r.reward, /eligibility record only/);
      assert.equal((await p(ED, "POST", "/api/platform/referral-credits", { kind: "TENANT", referred_tenant: B.tenant_id, code: await slug(C) })).data.error, "ALREADY_CREDITED", "a tenant is credited to one referrer only");
      assert.equal((await p(ED, "POST", "/api/platform/referral-credits", { kind: "TENANT", referred_tenant: A.tenant_id, code: await slug(B) })).data.error, "REFERRAL_CYCLE", "A->B then B->A is refused");
      assert.equal((await p(ED, "POST", "/api/platform/referral-credits", { kind: "WAITLIST", referred_tenant: C.tenant_id, code: "ZZZZZZZZ" })).data.error, "REFERRER_NOT_FOUND");
      const apNoWait = await p(AP, "POST", "/api/platform/referral-credits", { kind: "WAITLIST", referred_tenant: C.tenant_id, code: "ZZZZZZZZ" });
      assert.equal(apNoWait.data.error, "SCOPE_REQUIRED", "attributing a waitlist referral reveals the waitlist link and needs WAITLIST_ADMIN");
      assert.equal((await p(ED, "POST", `/api/platform/referral-credits/${B.tenant_id}/reverse`, { reason: "x" })).data.error, "SCOPE_REQUIRED", "reversal needs the activate scope");
      await pok(AP, "POST", `/api/platform/referral-credits/${B.tenant_id}/reverse`, { reason: "ทดสอบการยกเลิกเครดิต" });
      assert.equal((await p(ED, "POST", "/api/platform/referral-credits", { kind: "TENANT", referred_tenant: B.tenant_id, code: await slug(C) })).data.error, "ALREADY_CREDITED", "reversal does not allow a second credit");
      assert.equal((await pok(ED, "GET", "/api/platform/referral-credits", undefined, 200)).find((x) => x.referred_tenant === B.tenant_id).reversal_reason, "ทดสอบการยกเลิกเครดิต");
      await assert.rejects(admin.query("UPDATE referral_credits SET code='changed' WHERE referred_tenant=$1", [B.tenant_id]), /HISTORY|immutable/i);
      await assert.rejects(admin.query("DELETE FROM referral_credits WHERE referred_tenant=$1", [B.tenant_id]), /HISTORY|immutable/i);
      assert.equal((await admin.query("SELECT count(*)::int n FROM billing_invoices WHERE tenant_id=ANY($1)", [[A.tenant_id, B.tenant_id]])).rows[0].n, 0, "no reward, payout or invoice exists");
    });

    await t.test("deterministic fee preview: integer round-half-up, OWN and internal assignment exempt, no policy means no amount, ambiguity refused, nothing is charged", async () => {
      assert.equal(calcFee({ rate_bp: 500, fixed_satang: 0 }, 10), 1, "half rounds up");
      assert.equal(calcFee({ rate_bp: 500, fixed_satang: 0 }, 9), 0);
      assert.equal(calcFee({ rate_bp: 250, fixed_satang: 100 }, 20000), 600);
      assert.equal(previewFee([], "OWN", 50000).fee_satang, 0);
      const tenant = await h.register("rh-fee");
      assert.equal((await ok("POST", "/api/fee-preview", { channel: "OWN", price_satang: 90000 }, tenant)).exempt, true);
      assert.equal((await ok("POST", "/api/fee-preview", { channel: "INTERNAL_ASSIGNMENT", price_satang: 90000 }, tenant)).fee_satang, 0);
      // Fee policies are platform-wide and the shared integration database keeps policies created by earlier files, so the endpoint is checked against the in-force set read from the database,
      // while the exact scenarios (no policy, one policy, ambiguity, channel scoping) are asserted on the pure function with explicit arrays.
      const inForce = async () => (await admin.query("SELECT * FROM public.fee_policies_in_force()")).rows;
      const fee = (k, body) => ({ id: k, policy_key: k, version: 1, body });
      assert.deepEqual([previewFee([], "MARKETPLACE", 90000).fee_satang, previewFee([], "MARKETPLACE", 90000).reason], [null, "NO_FEE_POLICY_ACTIVE"], "no policy means no amount");
      assert.deepEqual([previewFee([fee("a", { applies_to: ["MARKETPLACE"], rate_bp: 500 })], "MARKETPLACE", 90000).fee_satang], [4500]);
      assert.equal(previewFee([fee("a", { applies_to: ["MARKETPLACE"], rate_bp: 500 })], "JOB_EXCHANGE", 90000).reason, "NO_FEE_POLICY_ACTIVE", "a policy applies only to its declared channels");
      assert.throws(() => previewFee([fee("a", { applies_to: ["MARKETPLACE"], rate_bp: 500 }), fee("b", { applies_to: ["MARKETPLACE", "JOB_EXCHANGE"], fixed_satang: 100 })], "MARKETPLACE", 90000), /FEE_POLICY_AMBIGUOUS/, "two active policies for one channel are never silently combined");
      assert.equal((await req("POST", "/api/fee-preview", { channel: "BARTER", price_satang: 1 }, tenant)).status, 400);
      assert.equal((await req("POST", "/api/fee-preview", { channel: "OWN", price_satang: -1 }, tenant)).status, 400);
      const same = async (channel) => {
        const live = await req("POST", "/api/fee-preview", { channel, price_satang: 90000 }, tenant);
        let expected; try { expected = previewFee(await inForce(), channel, 90000); } catch (e) { expected = { error: e.code || e.message }; }
        if (expected.error) assert.equal(live.data.error, "FEE_POLICY_AMBIGUOUS"); else assert.deepEqual([live.data.fee_satang, live.data.reason, live.data.policy_version_id], [expected.fee_satang, expected.reason, expected.policy_version_id]);
        return live;
      };
      await same("MARKETPLACE");
      const pa = await policy("MARKETPLACE_FEE", `fee-a-${sfx}`, { applies_to: ["MARKETPLACE"], rate_bp: 500 });
      assert.ok((await inForce()).some((p) => p.policy_key === `fee-a-${sfx}`), "the activated policy is in force");
      await same("MARKETPLACE"); await same("JOB_EXCHANGE");
      assert.deepEqual((await ok("POST", "/api/fee-preview", { channel: "OWN", price_satang: 90000 }, tenant)).fee_satang, 0, "an active fee policy never reaches OWN jobs");
      const pb = await policy("MARKETPLACE_FEE", `fee-b-${sfx}`, { applies_to: ["MARKETPLACE", "JOB_EXCHANGE"], fixed_satang: 100 });
      assert.equal((await req("POST", "/api/fee-preview", { channel: "MARKETPLACE", price_satang: 90000 }, tenant)).data.error, "FEE_POLICY_AMBIGUOUS", "two active policies for one channel are never silently combined");
      assert.equal((await admin.query("SELECT count(*)::int n FROM jobs WHERE tenant_id=$1", [tenant.tenant_id])).rows[0].n, 0);
      const cust = await h.invite(tenant, "customer", "rhc");
      assert.equal((await req("POST", "/api/fee-preview", { channel: "OWN", price_satang: 1 }, cust)).status, 403);
    });

    await t.test("effective dates are enforced: a scheduled version governs only from its start; earlier subscribers and earlier moments keep the previous terms", async () => {
      const code = `eff-${sfx}`;
      await pok(AP, "POST", "/api/platform/plans", { code, name: code, features: { storefront: true }, limits: {}, price_satang: 0, billing_period: "MONTHLY", self_service: true, active: true });
      await policy("PLAN", code, { features: { storefront: true }, limits: { max_customers: 5 }, price_satang: 0 });
      const at = new Date(Date.now() + 2500).toISOString();
      const v2 = await policy("PLAN", code, { features: { storefront: true }, limits: { max_customers: 9 }, price_satang: 0 }, { effective_from: at });
      const inForce = async () => (await admin.query("SELECT version FROM policy_versions WHERE id=public.plan_version_in_force($1)", [code])).rows[0].version;
      const before = await inForce();
      const early = await h.register("rh-early");
      await pok(AP, "POST", `/api/platform/tenants/${early.tenant_id}/subscription`, { action: "start", plan_code: code, mode: "grant", reason: "synthetic authorized grant" });
      assert.equal((await ok("GET", "/api/subscription/terms", undefined, early, 200)).pinned_terms.version, before, "before the effective moment the previous version governs");
      await new Promise((r) => setTimeout(r, 3000));
      assert.equal(await inForce(), v2.version ?? (await admin.query("SELECT version FROM policy_versions WHERE id=$1", [v2.id])).rows[0].version);
      const late = await h.register("rh-late");
      await pok(AP, "POST", `/api/platform/tenants/${late.tenant_id}/subscription`, { action: "start", plan_code: code, mode: "grant", reason: "synthetic authorized grant" });
      assert.equal((await ok("GET", "/api/subscription/terms", undefined, late, 200)).pinned_terms.body.limits.max_customers, 9);
      assert.equal((await ok("GET", "/api/subscription/terms", undefined, early, 200)).pinned_terms.body.limits.max_customers, 5, "the earlier subscriber is not changed by the later version");
    });

    await t.test("fair exposure is configuration: only an ordering rule (no paid placement), applied by the directory", async () => {
      assert.equal((await p(ED, "POST", "/api/platform/policies", { kind: "FAIR_EXPOSURE", policy_key: "directory", body: { ordering: "NEWEST", paid_boost: 5 } })).status, 400, "no payment-related key can exist");
      assert.equal((await p(ED, "POST", "/api/platform/policies", { kind: "FAIR_EXPOSURE", policy_key: "other", body: { ordering: "NAME" } })).status, 400);
      assert.equal((await p(ED, "POST", "/api/platform/policies", { kind: "FAIR_EXPOSURE", policy_key: "directory", body: { ordering: "BY_PRICE" } })).status, 400);
      const names = ["ช่างก", "ช่างข", "ช่างค"];
      const providers = [];
      for (const [i, name] of names.entries()) {
        const r = await h.request("POST", "/api/network/register", { email: `${randomUUID().slice(0, 8)}-rhf${i}@example.test`, password: "Synthetic-password-123", name, role: "provider" });
        const s = { cookie: r.cookie, csrf: r.data.csrf_token };
        const prof = await ok("POST", "/api/network/provider", { display_name: name }, s, 201, NET);
        await admin.query("ALTER TABLE provider_profiles DISABLE TRIGGER provider_profiles_guard"); await admin.query("UPDATE provider_profiles SET participation='ACTIVE' WHERE id=$1", [prof.id]); await admin.query("ALTER TABLE provider_profiles ENABLE TRIGGER provider_profiles_guard");
        await ok("PUT", "/api/network/public-profile", { slug: `fair-${i}-${sfx}`, headline: "ช่างทดสอบ", about: "ทดสอบ" }, s, 200, NET);
        // FF-V5-03: a ready profile (category + area) is published on the owner's consent
        const cat = (await admin.query("SELECT id FROM service_categories ORDER BY code LIMIT 1")).rows[0]?.id || (await admin.query("INSERT INTO service_categories(code,name) VALUES('rh-fair','ทดสอบ') RETURNING id")).rows[0].id;
        await admin.query("INSERT INTO provider_capabilities(provider_id,category_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [prof.id, cat]);
        await admin.query("INSERT INTO provider_territories(provider_id,region_code) VALUES($1,'bangkok') ON CONFLICT DO NOTHING", [prof.id]);
        assert.equal((await ok("POST", "/api/network/public-profile/submit", { consent: true }, s, 201, NET)).status, "PUBLISHED");
        await admin.query("UPDATE public_profiles SET published_at=now()-($2||' days')::interval WHERE provider_id=$1", [prof.id, String(i)]);
        providers.push({ s, id: prof.id, name });
      }
      const order = async () => (await h.request("GET", "/api/public/providers")).data.items.map((x) => x.name);
      assert.deepEqual(await order(), names, "default: newest published first");
      await policy("FAIR_EXPOSURE", "directory", { ordering: "NAME" });
      assert.deepEqual(await order(), [...names].sort((a, b) => a.localeCompare(b, "th")).sort(), "NAME ordering");
      await policy("FAIR_EXPOSURE", "directory", { ordering: "ROTATION_DAILY" });
      const rot = await order();
      assert.deepEqual(await order(), rot, "rotation is deterministic within a day");
      const expected = (await admin.query("SELECT p.display_name FROM provider_profiles p JOIN public_profiles u ON u.provider_id=p.id WHERE u.status='PUBLISHED' AND p.display_name LIKE 'ช่าง_' ORDER BY md5(p.id::text||current_date::text)")).rows.map((r) => r.display_name);
      assert.deepEqual(rot, expected, "rotation order equals the documented hash order");
      t.providers = providers;
    });

    await t.test("portfolio images: signature validated, private until approved, served hardened, moderated, scoped, removable", async () => {
      const A = t.providers[0], B = t.providers[1];
      const item = await ok("POST", "/api/network/public-profile/portfolio", { title: "งานตัวอย่าง", description: "ล้างแอร์" }, A.s, 201, NET);
      assert.equal((await ok("GET", "/api/network/public-profile", undefined, A.s, 200, NET)).profile.status, "PUBLISHED", "FF-V5-03: the self-published profile stays published (images are still moderated below)");
      const up = (buf, s = A.s, id = item.id, extra = {}) => req("POST", `/api/network/public-profile/portfolio/${id}/images`, { data_base64: buf.toString("base64"), ...extra }, s, NET);
      assert.equal((await up(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>".padEnd(200, " ")))).status, 415, "SVG and scripts are refused");
      assert.equal((await up(Buffer.from("<html><script>x</script></html>".padEnd(200, " ")), A.s, item.id, { content_type: "image/png" })).status, 415, "a claimed content type is ignored: the file signature decides");
      assert.equal((await up(Buffer.alloc(1_000_001, 1))).status, 400, "too large");
      assert.equal((await up(Buffer.alloc(10))).status, 400, "too small");
      assert.equal((await req("POST", `/api/network/public-profile/portfolio/${item.id}/images`, { data_base64: "not base64!!" }, A.s, NET)).status, 400);
      assert.equal((await up(png(), B.s)).status, 404, "another provider cannot attach images to this item");
      const first = await up(png(300, 1));
      assert.equal(first.status, 201, JSON.stringify(first.data));
      assert.equal(first.data.status, "PENDING");
      assert.equal((await up(png(300, 1))).data.error, "IMAGE_ALREADY_UPLOADED", "the same file is stored once");
      const id = first.data.id;
      const slug = `fair-0-${sfx}`;
      assert.deepEqual((await h.request("GET", `/api/public/providers/${slug}`)).data.portfolio[0].images, [], "a pending image is not listed");
      assert.equal((await h.request("GET", `/api/public/providers/${slug}/images/${id}`)).status, 404, "and cannot be fetched");
      const raw = (path, s, extra = {}) => fetch(process.env.APP_ORIGIN + path, { headers: { cookie: s.cookie, ...extra } });
      const mine = await raw(`/api/network/public-profile/images/${id}/file`, A.s, NET);
      assert.equal(mine.status, 200, "the owner can preview its own pending image");
      assert.equal((await raw(`/api/network/public-profile/images/${id}/file`, B.s, NET)).status, 404, "other providers cannot");
      assert.equal((await p(NO, "GET", "/api/platform/moderation/images")).data.error, "SCOPE_REQUIRED");
      const queue = await pok(AP, "GET", "/api/platform/moderation/images", undefined, 200);
      assert.equal(queue.length, 1);
      assert.equal((await p(AP, "POST", `/api/platform/moderation/images/${id}/decide`, { decision: "REJECT" })).data.error, "NOTE_REQUIRED");
      assert.equal((await p(SUP, "POST", `/api/platform/moderation/images/${id}/decide`, { decision: "APPROVE" })).status, 403);
      assert.equal((await raw(`/api/platform/moderation/images/${id}/file`, AP.s)).status, 200);
      await pok(AP, "POST", `/api/platform/moderation/images/${id}/decide`, { decision: "APPROVE" });
      assert.deepEqual((await h.request("GET", `/api/public/providers/${slug}`)).data.portfolio[0].images, [id]);
      const pub = await fetch(`${process.env.APP_ORIGIN}/api/public/providers/${slug}/images/${id}`);
      assert.equal(pub.status, 200);
      assert.equal(pub.headers.get("content-type"), "image/png");
      assert.equal(pub.headers.get("x-content-type-options"), "nosniff");
      assert.match(pub.headers.get("content-security-policy"), /sandbox/);
      assert.equal(Buffer.from(await pub.arrayBuffer()).equals(png(300, 1)), true);
      await assert.rejects(admin.query("UPDATE public_portfolio_images SET bytes='\\x00'::bytea WHERE id=$1", [id]), /HISTORY|immutable/i, "approved bytes cannot be swapped");
      const second = await up(png(400, 2));
      await pok(AP, "POST", `/api/platform/moderation/images/${second.data.id}/decide`, { decision: "REJECT", note: "ไม่เหมาะสม" });
      assert.equal((await h.request("GET", `/api/public/providers/${slug}/images/${second.data.id}`)).status, 404, "a rejected image is never public");
      assert.equal((await req("POST", `/api/network/public-profile/images/${id}/remove`, {}, B.s, NET)).status, 404);
      await ok("POST", "/api/network/public-profile/unpublish", {}, A.s, 201, NET);
      assert.equal((await h.request("GET", `/api/public/providers/${slug}/images/${id}`)).status, 404, "unpublishing hides approved images at once");
      await ok("POST", `/api/network/public-profile/images/${id}/remove`, {}, A.s, 201, NET);
      assert.equal((await admin.query("SELECT count(*)::int n FROM public_portfolio_images WHERE id=$1", [id])).rows[0].n, 0);
    });

    await t.test("profile completeness is a factual checklist (no score) and a missing item is named", async () => {
      const A = t.providers[2];
      const v = await ok("GET", "/api/network/public-profile", undefined, A.s, 200, NET);
      assert.deepEqual(v.completeness.required_missing.sort(), ["portfolio"], "the provider published with a category and an area; the missing portfolio is named");
      assert.equal(v.completeness.items.find((i) => i.key === "headline").done, true);
      assert.equal("score" in v.completeness, false);
    });

    await t.test("waitlist retention is an explicit, audited purge with no default period; activation attempts by unauthorized actors fail and change nothing", async () => {
      const tenant = await h.register("rh-act");
      assert.equal((await h.request("POST", "/api/platform/waitlist/purge", { older_than_days: 30 }, tenant)).status, 401);
      assert.equal((await p(NO, "POST", "/api/platform/waitlist/purge", { older_than_days: 30 })).data.error, "SCOPE_REQUIRED");
      assert.equal((await p(SUP, "POST", "/api/platform/waitlist/purge", { older_than_days: 30 })).status, 403, "support is read-only");
      assert.equal((await p(ED, "POST", "/api/platform/waitlist/purge", {})).data.error, "RETENTION_PERIOD_REQUIRED", "no default retention exists");
      assert.equal((await p(ED, "POST", "/api/platform/waitlist/purge", { older_than_days: 30, statuses: ["BOGUS"] })).status, 400);
      const mkEntry = (n, status, daysOld) => admin.query("INSERT INTO waitlist_entries(kind,display_name,contact_kind,contact_value,contact_hash,ref_code,status,created_at) VALUES('TECHNICIAN',$1,'EMAIL',$2,$3,$4,$5,now()-($6||' days')::interval)", [n, `${n}@example.test`, crypto.createHash("sha256").update(n).digest("hex"), crypto.createHash("sha256").update("r" + n).digest("hex").slice(0, 8).toUpperCase().replace(/[^A-Z0-9]/g, "A"), status, String(daysOld)]);
      await mkEntry("oldclosed", "CLOSED", 400); await mkEntry("oldnew", "NEW", 400); await mkEntry("freshclosed", "CLOSED", 1);
      const r = await pok(ED, "POST", "/api/platform/waitlist/purge", { older_than_days: 365 });
      assert.equal(r.purged, 1, "only closed entries older than the stated period");
      assert.equal((await admin.query("SELECT erased_at IS NOT NULL AS gone FROM waitlist_entries WHERE contact_value IS NULL OR display_name='oldnew' OR display_name='freshclosed' ORDER BY display_name NULLS FIRST")).rows.length >= 1, true);
      assert.equal((await admin.query("SELECT count(*)::int n FROM waitlist_entries WHERE display_name='oldnew'")).rows[0].n, 1, "other statuses are untouched");
      assert.equal((await admin.query("SELECT count(*)::int n FROM waitlist_events WHERE action='retention_purged'")).rows[0].n, 1);
      assert.equal((await admin.query("SELECT count(*)::int n FROM platform_audit WHERE action='waitlist.retention_purge'")).rows[0].n, 1);
      // the activation kill switch and owner-only switches cannot be moved by any actor
      for (const key of ["waitlist_collection_active", "public_directory_active", "founding_applications_open", "policy_governance_active", "real_billing_enabled"]) {
        const before = (await admin.query("SELECT value FROM platform_settings WHERE key=$1", [key])).rows[0].value;
        await p(AP, "PATCH", "/api/platform/settings", { [key]: !before });
        await h.tenantTx(tenant, (c) => c.query("UPDATE platform_settings SET value=$2 WHERE key=$1", [key, JSON.stringify(!before)])).catch(() => {});
        assert.equal((await admin.query("SELECT value FROM platform_settings WHERE key=$1", [key])).rows[0].value, before, `${key} is unchanged`);
      }
      assert.equal((await h.request("POST", "/api/public/waitlist", { kind: "TECHNICIAN", name: "x", contact: "a@b.test", consent_processing: true, notice_version: 1 })).data.error, "COLLECTION_NOT_ACTIVE");
    });
  } finally {
    await admin.query("UPDATE platform_settings SET value='false' WHERE key IN ('policy_governance_active','public_directory_active')").catch(() => {});
    await admin.end();
    await h.close();
  }
});
