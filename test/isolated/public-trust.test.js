"use strict";
// FF-PUBLIC-TRUST-001: a test-data-only deployment (FINDFIX_PUBLIC_BETA) must never present fixtures as real providers.
// Reproduces the production condition: providers verified through the MANUAL_REVIEW path (what the Beta fixture did with synthetic platform
// accounts), a published directory, a verified qualification and a published review. Every public projection must then say test_data,
// never verified, no verified qualification, no rating; booking eligibility ("bookable") stays what the database decides.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("../integration/helpers");
const { publicTrust } = require("../../server/public-trust");

const beta = { mode: "staging", publicBeta: true, syntheticOnly: true, betaSignup: "synthetic", betaMaxDbMb: 2048 };

test("public trust: test data never appears as a real or verified provider; closed gates stay closed", async (t) => {
  const h = await harness(beta);
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const NET = { "X-Actor": "network" };
  const sfx = randomUUID().slice(0, 6);
  const get = (p, s) => h.request("GET", p, undefined, s);
  // the switches are shared with other suites on this database: remember and restore them exactly
  const KEYS = ["public_directory_active", "waitlist_collection_active", "founding_applications_open"];
  const before = Object.fromEntries((await admin.query("SELECT key,value FROM platform_settings WHERE key=ANY($1)", [KEYS])).rows.map((r) => [r.key, r.value]));
  const setting = (key, on) => admin.query("UPDATE platform_settings SET value=$2::jsonb WHERE key=$1", [key, JSON.stringify(on)]);
  try {
    await admin.query("DELETE FROM auth_limits");
    // --- fixture: a provider verified by MANUAL_REVIEW with a published profile, a verified qualification and a published review
    const r = await h.request("POST", "/api/network/register", { email: `${sfx}-trust@example.test`, password: "Synthetic-password-123", name: "ช่างทดสอบความน่าเชื่อถือ", role: "provider" });
    const A = { cookie: r.cookie, csrf: r.data.csrf_token };
    const prov = await h.request("POST", "/api/network/provider", { display_name: "ช่างสังเคราะห์ ความน่าเชื่อถือ", description: "ทดสอบ", contact_phone: "0000000001" }, A, { ...NET, "Idempotency-Key": randomUUID() });
    assert.equal(prov.status, 201, JSON.stringify(prov.data));
    const id = prov.data.id, slug = `trust-${sfx}`;
    await admin.query("ALTER TABLE provider_profiles DISABLE TRIGGER provider_profiles_guard");
    await admin.query("UPDATE provider_profiles SET participation='ACTIVE',verification='VERIFIED',verification_method='MANUAL_REVIEW',verified_by=gen_random_uuid(),verified_at=now() WHERE id=$1", [id]);
    await admin.query("ALTER TABLE provider_profiles ENABLE TRIGGER provider_profiles_guard");
    const cat = (await admin.query("INSERT INTO service_categories(code,name) VALUES($1,'ล้างแอร์') RETURNING id", ["trust-" + sfx])).rows[0].id;
    await admin.query("INSERT INTO provider_capabilities(provider_id,category_id) VALUES($1,$2)", [id, cat]);
    await admin.query("INSERT INTO provider_territories(provider_id,region_code) VALUES($1,'bangkok')", [id]);
    await admin.query("INSERT INTO public_profiles(provider_id,slug,headline,about,status,reviewed_by,reviewed_at,published_at) VALUES($1,$2,'ช่างแอร์ทดสอบ','รับล้างแอร์',$3,gen_random_uuid(),now(),now())", [id, slug, "PUBLISHED"]);
    await admin.query("INSERT INTO provider_qualifications(provider_id,category_id,name,issuer,status,review_method,reviewed_by,reviewed_at) VALUES($1,$2,'ใบรับรองช่างแอร์','สถาบันทดสอบ','VERIFIED','MANUAL_REVIEW',gen_random_uuid(),now())", [id, cat]);
    await setting("public_directory_active", true);

    await t.test("the fixture really is 'verified' to the database (so the old projection would have claimed it)", async () => {
      const row = (await admin.query("SELECT verification,verification_method FROM provider_profiles WHERE id=$1", [id])).rows[0];
      assert.deepEqual(row, { verification: "VERIFIED", verification_method: "MANUAL_REVIEW" });
      const old = (await admin.query("SELECT public.public_provider_directory(NULL,NULL,false,NULL,20,0) AS card")).rows.map((x) => x.card);
      assert.equal(old.find((c) => c.slug === slug).verified, true, "the SQL projection alone says verified: the backend policy must correct it");
    });

    await t.test("directory, detail and search: test_data, never verified, no verified qualification, no rating; bookable kept", async () => {
      const dir = (await get("/api/public/providers")).data;
      assert.equal(dir.open, true); assert.equal(dir.test_data, true);
      const card = dir.items.find((c) => c.slug === slug);
      assert.deepEqual([card.verified, card.test_data, card.bookable, card.reviews], [false, true, true, null]);
      const detail = (await get(`/api/public/providers/${slug}`)).data;
      assert.deepEqual([detail.verified, detail.test_data, detail.bookable, detail.qualifications, detail.reviews], [false, true, true, [], null]);
      assert.equal(JSON.stringify(detail).includes("ใบรับรองช่างแอร์"), false, "the verified qualification is not listed");
      for (const q of ["", "?q=ช่าง", "?category=trust-" + sfx, "?region=bangkok"]) {
        const items = (await get("/api/public/providers" + q)).data.items;
        assert.ok(items.length >= 1 && items.every((i) => i.verified === false && i.test_data === true), "search " + q);
      }
      const only = (await get("/api/public/providers?verified=true")).data;
      assert.deepEqual([only.items, only.test_data], [[], true], "nothing is publicly verified, so the verified-only filter is empty");
      assert.equal((await get("/api/public/categories")).data.test_data, true);
    });

    await t.test("marketplace comparison, services and reviews carry the same policy", async () => {
      assert.equal((await get("/api/public/providers/" + slug + "/services")).data.test_data, true);
      const rev = (await get("/api/public/providers/" + slug + "/reviews")).data;
      assert.deepEqual([rev.reviews, rev.test_data], [[], true]);
      const grp = (await get("/api/public/marketplace/groups")).data;
      assert.ok(Array.isArray(grp.groups));
      const cmp = (await get("/api/public/marketplace/compare?group=does-not-exist")).data;
      assert.deepEqual([cmp.test_data, cmp.rows], [true, []]);
    });

    await t.test("no public endpoint leaks a verified claim for test data (sweep of every public JSON route)", async () => {
      const paths = ["/api/public/providers", `/api/public/providers/${slug}`, `/api/public/providers/${slug}/services`, `/api/public/providers/${slug}/reviews`, "/api/public/categories", "/api/public/marketplace/groups", "/api/public/founding", "/api/public/waitlist/config", "/api/public/release"];
      for (const p of paths) {
        const body = JSON.stringify((await get(p)).data);
        assert.equal(/"verified":true|"publicly_verified":true|MANUAL_REVIEW|"verification":"VERIFIED"/.test(body), false, p);
      }
    });

    await t.test("consumer quotation view: no verified provider in a test-data deployment (policy applied to the signed-in comparison)", async () => {
      const p = publicTrust(beta).quoteProvider({ provider_id: id, display_name: "x", verification: "VERIFIED", verification_method: "MANUAL_REVIEW", completed: 3 });
      assert.deepEqual([p.verified, p.test_data, p.verification, p.verification_method, p.completed], [false, true, "UNVERIFIED", null, 3]);
      const real = publicTrust({ publicBeta: false }).quoteProvider({ verification: "VERIFIED", verification_method: "MANUAL_REVIEW" });
      assert.deepEqual([real.verified, real.test_data], [true, false], "outside a test-data deployment real manual review still shows");
      assert.equal(publicTrust({ publicBeta: false }).quoteProvider({ verification: "VERIFIED", verification_method: "SYNTHETIC_FIXTURE" }).verified, false, "synthetic verification is never a public claim");
    });

    await t.test("policy module: items outside a test-data deployment keep verified; null/odd input is passed through", async () => {
      const real = publicTrust({ publicBeta: false }), test_ = publicTrust(beta);
      assert.deepEqual(real.item({ verified: true, qualifications: [{ name: "q" }], reviews: { count: 1 } }, true), { verified: true, qualifications: [{ name: "q" }], reviews: { count: 1 }, bookable: true, test_data: false });
      assert.deepEqual(test_.item({ verified: true, qualifications: [{ name: "q" }], reviews: { count: 1 } }, true), { verified: false, qualifications: [], reviews: null, bookable: true, test_data: true });
      assert.deepEqual(test_.item({ verified: false }, false), { verified: false, bookable: false, test_data: true });
      assert.equal(test_.item({ verified: true }).bookable, false, "bookable is never assumed: no eligibility answer means false");
      assert.equal(real.item({ verified: true }, undefined).bookable, false);
      // every synthetic deployment counts as test data, not only the one with the Beta flag: switching the flag off changes nothing
      assert.equal(publicTrust({ mode: "staging", publicBeta: false }).testData, true);
      assert.equal(publicTrust({ mode: "staging" }).testData, true);
      assert.equal(publicTrust({ mode: "test" }).testData, false, "local development/test databases are the only place real-looking output is exercised");
      assert.equal(test_.item(null), null);
      assert.deepEqual(test_.items(undefined), undefined);
      assert.equal(publicTrust().testData, false, "no configuration means no test-data claim");
    });

    await t.test("waitlist: in a synthetic-only deployment the form follows its gates and refuses every real contact; a test-data deployment without the synthetic channel stays closed", async () => {
      await setting("waitlist_collection_active", true);
      try {
        const noticeActive = (await admin.query("SELECT count(*)::int n FROM privacy_notices WHERE purpose='WAITLIST_PROCESSING' AND status='ACTIVE'")).rows[0].n > 0;
        const cfg = (await get("/api/public/waitlist/config")).data;
        // other suites may leave a notice active: the expectation follows the database, never the switch alone
        assert.deepEqual([cfg.open, cfg.reason ?? null], noticeActive ? [true, null] : [false, "PRIVACY_NOTICE_NOT_ACTIVE"]);
        if (cfg.open) assert.deepEqual([cfg.test_environment, cfg.synthetic_only], [true, "example.test"], "an open test form says so");
        const stored = async () => (await admin.query("SELECT count(*)::int n FROM waitlist_entries")).rows[0].n, entriesBefore = await stored();
        const real = await h.request("POST", "/api/public/waitlist", { kind: "TECHNICIAN", name: "ช่าง", contact: `${sfx}@gmail.com`, consent_processing: true, notice_version: 1, website: "" });
        assert.ok(real.status >= 400 && real.status < 500, `a real-looking contact is refused (${real.status})`);
        assert.equal(await stored(), entriesBefore, "nothing was stored");
        const { publicTrust: pt } = require("../../server/public-trust");
        assert.equal(pt({ publicBeta: true, mode: "staging", syntheticOnly: true }).syntheticRegistration, true);
        assert.equal(pt({ publicBeta: true }).syntheticRegistration, false, "test data without the synthetic-only flag never opens the form");
        const { collectionBlocker } = require("../../server/acquisition");
        assert.equal(collectionBlocker(true, { WAITLIST_PROCESSING: {} }, pt({ publicBeta: true })), "TEST_ENVIRONMENT");
      } finally { await setting("waitlist_collection_active", before.waitlist_collection_active); }
    });

    await t.test("founding: the switch alone is not availability; the public API and the console agree (no open program)", async () => {
      await setting("founding_applications_open", true);
      try {
        // availability = switch AND an open program; other suites may leave a program open, so the expectation follows the database
        const programOpen = (await admin.query("SELECT count(*)::int n FROM founding_programs WHERE status='OPEN'")).rows[0].n > 0;
        assert.equal((await get("/api/public/founding")).data.open, programOpen);
        const mk = async (name) => { const u = await h.register(name); await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [u.user_id]); await admin.query("INSERT INTO platform_admin_scopes(user_id,scope) VALUES($1,'WAITLIST_ADMIN')", [u.user_id]); const l = await h.request("POST", "/api/platform/login", { email: u.email, password: "Synthetic-password-123" }); assert.equal(l.status, 201, JSON.stringify(l.data)); return { cookie: l.cookie, csrf: l.data.csrf_token }; };
        const S = await mk("trust-admin");
        const s = (await get("/api/platform/acquisition/settings", S)).data;
        assert.equal(s.founding_applications_open, true, "configured intent is reported as it is");
        assert.deepEqual(s.effective.founding, { open: programOpen, reason: programOpen ? null : "NO_OPEN_PROGRAM" }, "the console reports exactly what the public sees, with the reason when closed");
        assert.equal(s.test_environment, true);
        assert.deepEqual(s.effective.directory, { open: true, reason: null, test_data: true });
      } finally { await setting("founding_applications_open", before.founding_applications_open); }
    });

    // ---------------- FF-PUBLIC-TRUST-001 final correction ----------------
    await t.test("bookable is only a display of the database eligibility (provider_eligible); it cannot be set or influenced from outside", async () => {
      const synthetic = async (n) => admin.query("SELECT value FROM platform_settings WHERE key='synthetic_verification_allowed'").then((r) => r.rows[0]?.value);
      const mk = async (label, set) => {
        const reg = await h.request("POST", "/api/network/register", { email: `${sfx}-${label}@example.test`, password: "Synthetic-password-123", name: "ช่าง " + label, role: "provider" });
        const sess = { cookie: reg.cookie, csrf: reg.data.csrf_token };
        const pr = await h.request("POST", "/api/network/provider", { display_name: "ช่างตรวจสิทธิ์ " + label, description: "ทดสอบ", contact_phone: "0000000002" }, sess, { ...NET, "Idempotency-Key": randomUUID() });
        const pid = pr.data.id, slug = `elig-${label}-${sfx}`;
        await admin.query("ALTER TABLE provider_profiles DISABLE TRIGGER provider_profiles_guard");
        await admin.query(`UPDATE provider_profiles SET participation='ACTIVE',${set} WHERE id=$1`, [pid]);
        await admin.query("ALTER TABLE provider_profiles ENABLE TRIGGER provider_profiles_guard");
        await admin.query("INSERT INTO public_profiles(provider_id,slug,headline,about,status,reviewed_by,reviewed_at,published_at) VALUES($1,$2,'ทดสอบสิทธิ์','x','PUBLISHED',gen_random_uuid(),now(),now())", [pid, slug]);
        return { pid, slug };
      };
      const S = await mk("syn", "verification='VERIFIED',verification_method='SYNTHETIC_FIXTURE',verified_by=gen_random_uuid(),verified_at=now()");
      const U = await mk("unv", "verification='UNVERIFIED',verification_method=NULL");
      const eligibleSql = async (id) => (await admin.query("SELECT public.provider_eligible($1) AS ok", [id])).rows[0].ok;
      const publicBy = async () => Object.fromEntries((await get("/api/public/providers?limit=50")).data.items.map((i) => [i.slug, i]));
      const target = (slugX) => admin.query("SELECT count(*)::int n FROM public.marketplace_request_target($1,NULL)", [slugX]).then((r) => r.rows[0].n);
      const prev = await synthetic();
      try {
        for (const allowed of [true, false]) {
          await admin.query("UPDATE platform_settings SET value=$1::jsonb WHERE key='synthetic_verification_allowed'", [JSON.stringify(allowed)]);
          const by = await publicBy();
          for (const x of [S, U, { pid: id, slug }]) {
            assert.equal(by[x.slug].bookable, await eligibleSql(x.pid), `bookable equals provider_eligible for ${x.slug} (synthetic allowed: ${allowed})`);
            assert.equal(by[x.slug].verified, false, "never verified publicly in a test-data deployment");
            assert.equal(by[x.slug].test_data, true);
          }
          assert.equal(by[S.slug].bookable, allowed, "a synthetic verification is bookable only while the database allows it");
          assert.equal(by[U.slug].bookable, false, "an unverified provider is never bookable");
          // the entry point enforces eligibility itself, independent of what any screen shows
          assert.equal(await target(S.slug), allowed ? 1 : 0, "the booking/quotation target exists exactly while the database says eligible");
          assert.equal(await target(U.slug), 0);
          assert.equal((await get(`/api/public/providers/${S.slug}`)).data.bookable, allowed, "detail agrees with the directory");
        }
        // nothing a caller sends changes it
        const forged = (await get(`/api/public/providers?limit=50&bookable=true&verified=false&test_data=false`)).data.items.find((i) => i.slug === U.slug);
        assert.deepEqual([forged.bookable, forged.test_data], [false, true]);
      } finally { await admin.query("UPDATE platform_settings SET value=$1::jsonb WHERE key='synthetic_verification_allowed'", [JSON.stringify(prev ?? false)]); }
      // and the booking/quotation entry points do their own check: an ineligible provider has no booking target whatever the interface shows
      assert.equal(await target(U.slug), 0, "the quotation target function returns nothing for an unverified provider");
      await admin.query("ALTER TABLE provider_profiles DISABLE TRIGGER provider_profiles_guard");
      await admin.query("UPDATE provider_profiles SET participation='WITHDRAWN' WHERE id=ANY($1)", [[S.pid, U.pid]]);
      await admin.query("ALTER TABLE provider_profiles ENABLE TRIGGER provider_profiles_guard");
    });

    await t.test("synthetic to real: this synthetic database fails the real-data gate and the marker is not written", async () => {
      const { checkRealDataGate, markReal } = require("../../server/real-data-gate");
      const q = (sql, a) => admin.query(sql, a);
      const r = await checkRealDataGate(q, {});
      const got = r.failures.map((f) => f.id);
      assert.equal(r.ok, false);
      assert.ok(got.includes("G1") && got.includes("G2"), "no REAL marker and synthetic (example.test) accounts present: " + got);
      const before = (await admin.query("SELECT count(*)::int n FROM platform_settings WHERE key='data_environment'")).rows[0].n;
      const m = await markReal(q, {});
      assert.deepEqual([m.ok, m.written], [false, false]);
      assert.equal((await admin.query("SELECT count(*)::int n FROM platform_settings WHERE key='data_environment'")).rows[0].n, before, "nothing was written");
      // the interface follows the server: with the Beta flag turned OFF but the staging mode kept, the same data is still reported as test data
      const policy = publicTrust({ mode: "staging", publicBeta: false });
      assert.equal(policy.item({ verified: true }, true).verified, false);
      assert.equal(policy.item({ verified: true }, true).test_data, true);
    });
  } finally {
    for (const k of KEYS) if (before[k] !== undefined) await setting(k, before[k]).catch(() => {});
    // leave the shared isolated database as found: the fixture provider leaves the directory and its category is switched off
    await admin.query("ALTER TABLE provider_profiles DISABLE TRIGGER provider_profiles_guard").catch(() => {});
    await admin.query("UPDATE provider_profiles SET participation='WITHDRAWN' WHERE display_name='ช่างสังเคราะห์ ความน่าเชื่อถือ'").catch(() => {});
    await admin.query("ALTER TABLE provider_profiles ENABLE TRIGGER provider_profiles_guard").catch(() => {});
    await admin.query("UPDATE service_categories SET active=false WHERE code LIKE 'trust-%'").catch(() => {});
    await admin.end();
    await h.close();
  }
});
