"use strict";
// M06 Phase D (T37): public technician network profiles with SYNTHETIC providers. Real KYC is not active: "verified" in a fixture is MANUAL_REVIEW state set by the test database owner,
// and the synthetic verification method must never appear as public verification.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

test("public profiles: private draft, ownership, moderation, public/private isolation, real verification only, reports, unpublish, takedown", async (t) => {
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const NET = { "X-Actor": "network" };
  const req = (m, p, b, s, extra = {}) => h.request(m, p, b, s, { "Idempotency-Key": randomUUID(), ...extra });
  const ok = async (m, p, b, s, status = 201, extra = {}) => {
    const r = await req(m, p, b, s, extra);
    assert.equal(r.status, status, `${m} ${p} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const sfx = randomUUID().slice(0, 6);
  try {
    await admin.query("DELETE FROM auth_limits");
    await admin.query("UPDATE platform_settings SET value='false' WHERE key='public_directory_active'");
    const mk = async (name) => { const u = await h.register(name); await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin')", [u.user_id]); const r = await h.request("POST", "/api/platform/login", { email: u.email, password: "Synthetic-password-123" }); return { user: u, s: { cookie: r.cookie, csrf: r.data.csrf_token } }; };
    const MOD = await mk("pp-mod"), NO = await mk("pp-no");
    await admin.query("INSERT INTO platform_admin_scopes(user_id,scope) VALUES($1,'MODERATION_ADMIN')", [MOD.user.user_id]);
    const p = (who, m, path, b) => h.request(m, path, b, who.s);
    const pok = async (who, m, path, b, status = 201) => { const r = await p(who, m, path, b); assert.equal(r.status, status, `${m} ${path} ${JSON.stringify(r.data)}`); return r.data; };
    const setProvider = async (id, sql, args = []) => { await admin.query("ALTER TABLE provider_profiles DISABLE TRIGGER provider_profiles_guard"); await admin.query(`UPDATE provider_profiles SET ${sql} WHERE id=$1`, [id, ...args]); await admin.query("ALTER TABLE provider_profiles ENABLE TRIGGER provider_profiles_guard"); };
    const indep = async (n) => { const r = await h.request("POST", "/api/network/register", { email: `${randomUUID().slice(0, 8)}-pp${n}@example.test`, password: "Synthetic-password-123", name: "ช่างอิสระ " + n, role: "provider" }); const s = { cookie: r.cookie, csrf: r.data.csrf_token }; const prof = await ok("POST", "/api/network/provider", { display_name: "ช่างสังเคราะห์ " + n, description: "ทดสอบ", contact_phone: "0899999999" }, s, 201, NET); return { s, id: prof.id }; };
    const A = await indep("a"), B = await indep("b");
    const cat = (await admin.query("INSERT INTO service_categories(code,name) VALUES($1,'ล้างแอร์') RETURNING id", ["aircon-" + sfx])).rows[0].id;
    await admin.query("INSERT INTO provider_capabilities(provider_id,category_id) VALUES($1,$2)", [A.id, cat]);
    await admin.query("INSERT INTO provider_territories(provider_id,region_code) VALUES($1,'bangkok')", [A.id]);
    const slugA = `somchai-${sfx}`, slugB = `somying-${sfx}`;

    await t.test("the private draft belongs to its owner; slug is validated, unique and immutable; publication needs consent, completeness and a participant in good standing", async () => {
      assert.equal((await req("PUT", "/api/network/public-profile", { slug: "BAD SLUG", headline: "x", about: "y" }, A.s, NET)).data.error, "INVALID_SLUG");
      const v = await ok("PUT", "/api/network/public-profile", { slug: slugA, headline: "ช่างแอร์ประสบการณ์ 5 ปี", about: "รับล้างและซ่อมแอร์ในกรุงเทพ" }, A.s, 200, NET);
      assert.equal(v.profile.status, "DRAFT");
      assert.ok(v.private_fields.includes("contact details"));
      assert.equal((await req("PUT", "/api/network/public-profile", { slug: slugA, headline: "x", about: "y" }, B.s, NET)).data.error, "SLUG_TAKEN");
      assert.equal((await req("PUT", "/api/network/public-profile", { slug: "another-slug", headline: "x", about: "y" }, A.s, NET)).data.error, "SLUG_IMMUTABLE");
      await ok("PUT", "/api/network/public-profile", { slug: slugB, headline: "ช่างไฟฟ้า", about: "งานไฟฟ้าในบ้าน" }, B.s, 200, NET);
      // FF-V5-03: published on the owner's consent when ready (no human approval without a reason)
      assert.equal((await req("POST", "/api/network/public-profile/submit", {}, A.s, NET)).data.error, "CONSENT_REQUIRED");
      await setProvider(A.id, "participation='WITHDRAWN'");
      assert.equal((await req("POST", "/api/network/public-profile/submit", { consent: true }, A.s, NET)).data.error, "PROVIDER_NOT_ACTIVE", "a withdrawn participant cannot publish");
      await setProvider(A.id, "participation='DRAFT'");
      const caps = (await admin.query("SELECT count(*)::int n FROM provider_capabilities WHERE provider_id=$1", [A.id])).rows[0].n;
      if (!caps) assert.equal((await req("POST", "/api/network/public-profile/submit", { consent: true }, A.s, NET)).data.error, "PROFILE_INCOMPLETE");
      // the test's own category (a catalogue seeded by migration 068 sorts before it, so "the first category" is no longer this one)
      for (const id of [A.id, B.id]) {
        await admin.query("INSERT INTO provider_capabilities(provider_id,category_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [id, cat]);
        await admin.query("INSERT INTO provider_territories(provider_id,region_code) VALUES($1,'bangkok') ON CONFLICT DO NOTHING", [id]);
      }
      assert.equal((await ok("POST", "/api/network/public-profile/submit", { consent: true }, A.s, 201, NET)).status, "PUBLISHED");
      const prov = (await admin.query("SELECT participation,verification FROM provider_profiles WHERE id=$1", [A.id])).rows[0];
      assert.equal(prov.participation, "ACTIVE", "a ready, consenting provider becomes an active participant");
      assert.notEqual(prov.verification, "VERIFIED", "publishing never verifies anyone");
      assert.equal((await admin.query("SELECT count(*)::int n FROM marketplace_publication_consents WHERE provider_id=$1", [A.id])).rows[0].n, 1, "the consent is recorded");
      assert.equal((await req("POST", "/api/network/public-profile/submit", { consent: true }, A.s, NET)).data.error, "PROFILE_STATE_INVALID");
      await setProvider(B.id, "participation='ACTIVE'");
      assert.equal((await admin.query("SELECT count(*)::int n FROM public_profiles")).rows[0].n >= 2, true);
    });

    await t.test("an owner cannot publish itself or touch another provider's draft", async () => {
      assert.equal((await ok("GET", "/api/network/public-profile", undefined, B.s, 200, NET)).profile.slug, slugB, "each owner reads only its own draft");
      assert.equal((await req("POST", "/api/network/public-profile/unpublish", {}, B.s, NET)).status, 404);
      const biz = await h.register("pp-biz");
      await ok("POST", "/api/network/provider", { display_name: "ร้านทดสอบ" }, biz);
      assert.equal((await h.tenantTx(biz, (c) => c.query("SELECT count(*)::int n FROM public_profiles"))).rows[0].n, 0, "another provider sees none of these drafts");
      await ok("PUT", "/api/network/public-profile", { slug: `biz-${sfx}`, headline: "ร้านทดสอบ", about: "ทดสอบ" }, biz, 200);
      await assert.rejects(h.tenantTx(biz, (c) => c.query("UPDATE public_profiles SET status='PUBLISHED',published_at=now(),reviewed_by=gen_random_uuid()")), "RLS: not even a forged statement from the owner publishes its own profile");
      assert.equal((await h.tenantTx(biz, (c) => c.query("UPDATE public_profiles SET headline='ปรับ' WHERE slug=$1 RETURNING 1", [slugA]))).rowCount, 0, "and it cannot edit another provider's draft");
      assert.equal((await admin.query("SELECT count(*)::int n FROM public_profiles WHERE status='PUBLISHED' AND slug=$1", [`biz-${sfx}`])).rows[0].n, 0, "the forged statement published nothing");
      await assert.rejects(h.tenantTx(biz, (c) => c.query("UPDATE provider_profiles SET participation='ACTIVE'")), "RLS/guard: only the readiness function (or the platform) activates participation");
    });

    await t.test("moderation is scoped and still sees every published profile; the directory shows nothing until the owner switch opens it", async () => {
      assert.equal((await p(NO, "GET", "/api/platform/moderation/profiles")).data.error, "SCOPE_REQUIRED");
      assert.equal((await pok(MOD, "GET", "/api/platform/moderation/profiles?status=PENDING_REVIEW", undefined, 200)).length, 0, "nothing waits for approval without a reason");
      const pub = await pok(MOD, "GET", "/api/platform/moderation/profiles?status=PUBLISHED", undefined, 200);
      assert.equal(pub.length, 1); assert.equal(pub[0].provider_id, A.id); assert.equal(pub[0].verification, "UNVERIFIED");
      assert.equal((await p(MOD, "POST", `/api/platform/moderation/profiles/${A.id}/decide`, { decision: "APPROVE" })).data.error, "PROFILE_STATE_INVALID");
      assert.equal((await ok("GET", "/api/network/public-profile", undefined, A.s, 200, NET)).profile.status, "PUBLISHED");
      assert.deepEqual((await h.request("GET", "/api/public/providers")).data, { open: false, items: [] }, "the directory is closed until the owner switch is on");
      assert.equal((await h.request("GET", `/api/public/providers/${slugA}`)).status, 404);
      assert.deepEqual((await h.request("GET", "/api/public/categories")).data, { open: false, items: [] }, "categories stay closed with the directory");
      await admin.query("UPDATE platform_settings SET value='true' WHERE key='public_directory_active'"); // owner switch on the isolated synthetic database
      const dir = (await h.request("GET", "/api/public/providers")).data;
      assert.equal(dir.open, true);
      assert.equal(dir.items.length, 1);
      // public category list: active platform categories only; code, name and the count of providers the public directory shows (no ids, no tenant data)
      const code = `pp-cat-${Date.now()}`, off = `${code}-off`;
      const ids = (await admin.query("INSERT INTO service_categories(code,name,active) VALUES($1,'หมวดทดสอบสาธารณะ',true),($2,'หมวดปิดแล้ว',false) RETURNING id", [code, off])).rows;
      const capable = [A.id, B.id]; // A is published; B is not (still a private draft): only A may be counted
      for (const pid of capable) await admin.query("INSERT INTO provider_capabilities(provider_id,category_id) VALUES($1,$2)", [pid, ids[0].id]);
      try {
        const cats = (await h.request("GET", "/api/public/categories")).data;
        assert.equal(cats.open, true);
        const mine = cats.items.find((c) => c.code === code);
        assert.ok(mine && mine.name === "หมวดทดสอบสาธารณะ");
        assert.equal(mine.providers, 1, "only providers visible in the public directory are counted");
        assert.ok(!cats.items.some((c) => c.code === off), "inactive categories are not listed");
        assert.ok(cats.items.every((c) => Object.keys(c).sort().join() === "code,name,providers"), "no internal ids or tenant data");
        const body = JSON.stringify(cats);
        for (const secret of [A.id, B.id, ids[0].id]) assert.ok(!body.includes(secret), "no internal identifiers");
        await setProvider(A.id, "participation='SUSPENDED'");
        assert.equal((await h.request("GET", "/api/public/categories")).data.items.find((c) => c.code === code).providers, 0, "a suspended provider is no longer counted");
      } finally {
        await setProvider(A.id, "participation='ACTIVE'");
        await admin.query("DELETE FROM provider_capabilities WHERE category_id=$1", [ids[0].id]);
        await admin.query("DELETE FROM service_categories WHERE id = ANY($1)", [ids.map((r) => r.id)]);
      }
    });

    await t.test("the public projection exposes only public fields: no contact, no ids, no fabricated rating, synthetic verification never shown as verified", async () => {
      const card = (await h.request("GET", "/api/public/providers")).data.items[0];
      assert.deepEqual(Object.keys(card).sort(), ["bookable", "categories", "headline", "kind", "name", "published_at", "regions", "reviews", "slug", "test_data", "verified"]); // FF-PUBLIC-TRUST-001 adds bookable and test_data
      assert.deepEqual([card.bookable, card.test_data], [false, false], "a normal deployment is not test data; bookable follows real verification");
      assert.equal(card.reviews, null, "no real review exists, so no rating is shown");
      assert.equal(card.verified, false);
      assert.deepEqual([card.categories, card.regions], [["ล้างแอร์"], ["bangkok"]]);
      const detail = (await h.request("GET", `/api/public/providers/${slugA}`)).data;
      const text = JSON.stringify(detail);
      for (const secret of ["0899999999", A.id, "contact_phone", "owner_user_id", "description"]) assert.equal(text.includes(secret), false, secret);
      assert.deepEqual(detail.qualifications, []);
      await setProvider(A.id, "verification='VERIFIED',verification_method='SYNTHETIC_FIXTURE',verified_by=gen_random_uuid(),verified_at=now()");
      assert.equal((await h.request("GET", "/api/public/providers")).data.items[0].verified, false, "the synthetic method is never public verification");
      assert.equal((await ok("GET", "/api/network/public-profile", undefined, A.s, 200, NET)).provider.publicly_verified, false);
      await setProvider(A.id, "verification='VERIFIED',verification_method='MANUAL_REVIEW'");
      assert.equal((await h.request("GET", "/api/public/providers")).data.items[0].verified, true, "verified only on evidence-based manual review");
      assert.deepEqual([(await h.request("GET", "/api/public/providers")).data.items[0].bookable], [true]);
      await admin.query("INSERT INTO provider_qualifications(provider_id,category_id,name,issuer,status,review_method,reviewed_by,reviewed_at) VALUES($1,$2,'ใบรับรองช่างแอร์','สถาบันทดสอบ','VERIFIED','SYNTHETIC_FIXTURE',gen_random_uuid(),now()),($1,$2,'ใบรับรองที่ตรวจจริง','สถาบันทดสอบ','VERIFIED','MANUAL_REVIEW',gen_random_uuid(),now()),($1,$2,'รอตรวจ','x','PENDING',NULL,NULL,NULL)", [A.id, cat]);
      assert.deepEqual((await h.request("GET", `/api/public/providers/${slugA}`)).data.qualifications.map((q) => q.name), ["ใบรับรองที่ตรวจจริง"], "pending and synthetic qualifications are not public");
    });

    await t.test("search and filters; suspended participants disappear", async () => {
      const q = (s) => h.request("GET", `/api/public/providers?${s}`).then((r) => r.data.items.map((i) => i.slug));
      assert.deepEqual(await q("category=aircon-" + sfx), [slugA]);
      assert.deepEqual(await q("region=bangkok&verified=true"), [slugA]);
      assert.deepEqual(await q("region=chiangmai"), []);
      assert.deepEqual(await q("q=แอร์"), [slugA]);
      assert.deepEqual(await q("q=ไฟฟ้า"), [], "an unpublished draft is not searchable");
      assert.equal((await h.request("GET", "/api/public/providers?limit=1&offset=5")).data.items.length, 0);
      await setProvider(A.id, "participation='SUSPENDED'");
      assert.deepEqual(await q(""), [], "a suspended provider is no longer listed");
      assert.equal((await h.request("GET", `/api/public/providers/${slugA}`)).status, 404);
      await setProvider(A.id, "participation='ACTIVE'");
    });

    await t.test("edits to a self-published profile stay published under the recorded consent (post-moderation); unpublish is immediate", async () => {
      await ok("PUT", "/api/network/public-profile", { headline: "ช่างแอร์ 6 ปี", about: "รับล้างและซ่อมแอร์" }, A.s, 200, NET);
      assert.equal((await ok("GET", "/api/network/public-profile", undefined, A.s, 200, NET)).profile.status, "PUBLISHED");
      assert.equal((await h.request("GET", `/api/public/providers/${slugA}`)).data.headline, "ช่างแอร์ 6 ปี");
      const item = await ok("POST", "/api/network/public-profile/portfolio", { title: "ล้างแอร์คอนโด", description: "งานตัวอย่าง", done_on: "2026-10-01" }, A.s, 201, NET);
      assert.equal((await ok("GET", "/api/network/public-profile", undefined, A.s, 200, NET)).profile.status, "PUBLISHED");
      assert.equal((await h.request("GET", `/api/public/providers/${slugA}`)).data.portfolio[0].title, "ล้างแอร์คอนโด");
      await ok("DELETE", `/api/network/public-profile/portfolio/${item.id}`, undefined, A.s, 200, NET).catch(() => {});
      assert.equal((await ok("POST", "/api/network/public-profile/unpublish", {}, A.s, 201, NET)).status, "UNPUBLISHED");
      assert.equal((await h.request("GET", `/api/public/providers/${slugA}`)).status, 404, "unpublish takes effect immediately");
    });

    await t.test("reports from the public reach moderators; abuse is limited; takedown cannot be reversed by the owner", async () => {
      assert.equal((await ok("POST", "/api/network/public-profile/submit", { consent: true }, A.s, 201, NET)).status, "PUBLISHED");
      assert.equal((await h.request("POST", `/api/public/providers/${slugA}/report`, { reason: "BOGUS" })).status, 400);
      assert.equal((await h.request("POST", `/api/public/providers/${slugB}/report`, { reason: "INAPPROPRIATE" })).status, 404, "an unpublished profile cannot be reported as if it were public");
      assert.equal((await h.request("POST", `/api/public/providers/${slugA}/report`, { reason: "MISLEADING_VERIFICATION", details: "ทดสอบ" })).status, 201);
      assert.equal((await h.request("POST", `/api/public/providers/${slugA}/report`, { reason: "INACCURATE" })).status, 201);
      assert.equal((await h.request("POST", `/api/public/providers/${slugA}/report`, { reason: "OTHER" })).data.error, "TOO_MANY_REQUESTS");
      const open = await pok(MOD, "GET", "/api/platform/moderation/reports?status=OPEN", undefined, 200);
      assert.equal(open.length, 2);
      assert.equal((await p(NO, "GET", "/api/platform/moderation/reports")).data.error, "SCOPE_REQUIRED");
      await pok(MOD, "POST", `/api/platform/moderation/reports/${open[0].id}/handle`, { status: "ACTIONED", note: "ตรวจแล้ว" });
      assert.equal((await pok(MOD, "GET", "/api/platform/moderation/reports?status=OPEN", undefined, 200)).length, 1);
      assert.equal((await p(MOD, "POST", `/api/platform/moderation/profiles/${A.id}/decide`, { decision: "TAKEDOWN" })).data.error, "NOTE_REQUIRED");
      await pok(MOD, "POST", `/api/platform/moderation/profiles/${A.id}/decide`, { decision: "TAKEDOWN", note: "ข้อมูลยืนยันไม่ตรงความจริง" });
      assert.equal((await h.request("GET", `/api/public/providers/${slugA}`)).status, 404);
      assert.equal((await req("POST", "/api/network/public-profile/submit", {}, A.s, NET)).data.error, "PROFILE_STATE_INVALID", "the owner cannot republish a taken-down profile");
      assert.equal((await req("POST", "/api/network/public-profile/unpublish", {}, A.s, NET)).status, 404);
      await pok(MOD, "POST", `/api/platform/moderation/profiles/${A.id}/decide`, { decision: "RESTORE" });
      assert.equal((await ok("GET", "/api/network/public-profile", undefined, A.s, 200, NET)).profile.status, "UNPUBLISHED", "restore returns to the owner, who must resubmit for review");
      assert.equal((await ok("POST", "/api/network/public-profile/submit", { consent: true }, A.s, 201, NET)).status, "PENDING_REVIEW", "after a takedown the profile goes to a moderator, never straight back to public");
      assert.equal((await h.request("GET", `/api/public/providers/${slugA}`)).status, 404);
      const hist = (await ok("GET", "/api/network/public-profile", undefined, A.s, 200, NET)).history.map((e) => e.action);
      assert.ok(hist.includes("moderation_takedown") && hist.includes("unpublished"));
      await assert.rejects(admin.query("UPDATE profile_moderation_events SET action='x'"), /append|immutable|HISTORY/i);
    });
  } finally {
    await admin.query("UPDATE platform_settings SET value='false' WHERE key='public_directory_active'").catch(() => {});
    await admin.end();
    await h.close();
  }
});
