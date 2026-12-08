"use strict";
// M06 Phase A: pre-launch waitlist. SYNTHETIC records only. Collection is inactive by default; the switch is owner-only and is flipped here on a disposable database.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { harness } = require("./helpers");

test("waitlist: closed by default, notices and consent, dedupe, attribution, anti-spam, data-subject rights, scoped administration", async (t) => {
  // These scenarios send several codes to one contact back to back; the N0 per-contact cool-down (default 30 s) is covered in test/isolated/n0-hardening.test.js.
  const gap = process.env.N0_OTP_CONTACT_GAP_SECONDS; process.env.N0_OTP_CONTACT_GAP_SECONDS = "0";
  t.after(() => { if (gap === undefined) delete process.env.N0_OTP_CONTACT_GAP_SECONDS; else process.env.N0_OTP_CONTACT_GAP_SECONDS = gap; });
  const h = await harness();
  const admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await admin.connect();
  const makeMailbox = require("../support/waitlist-mailbox");
  let mailbox = makeMailbox();
  const pub = (m, p, b) => m === "POST" && p === "/api/public/waitlist" ? mailbox.submit(h, b) : h.request(m, p, b);
  const form = (over = {}) => ({ kind: "TECHNICIAN", name: "ช่างสังเคราะห์", contact: `${randomUUID().slice(0, 8)}@example.test`, province: "กรุงเทพมหานคร", trade: "aircon", consent_processing: true, notice_version: 1, source: { utm_source: "facebook", utm_campaign: "founding" }, website: "", ...over });
  try {
    await admin.query("DELETE FROM auth_limits");
    await admin.query("UPDATE platform_settings SET value='false' WHERE key='waitlist_collection_active'");
    const root = await h.register("wl");
    const lite = await h.register("wl2");
    const tenant = await h.register("wl3");
    await admin.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'admin'),($2,'support')", [root.user_id, lite.user_id]);
    const login = async (u) => { const r = await h.request("POST", "/api/platform/login", { email: u.email, password: "Synthetic-password-123" }); return { cookie: r.cookie, csrf: r.data.csrf_token }; };
    const P = await login(root), S = await login(lite);
    const preq = (m, p, b, s = P) => h.request(m, p, b, s);
    const count = async (sql, args = []) => (await admin.query(sql, args)).rows[0].n;

    await t.test("closed by default: no form, no collection, nothing stored", async () => {
      const baseline = await count("SELECT count(*)::int n FROM waitlist_entries");
      assert.deepEqual((await pub("GET", "/api/public/waitlist/config")).data, { open: false, reason: "COLLECTION_NOT_ACTIVE" });
      assert.equal((await pub("POST", "/api/public/waitlist", form())).data.error, "COLLECTION_NOT_ACTIVE");
      assert.equal(await count("SELECT count(*)::int n FROM waitlist_entries"), baseline, "nothing was stored while closed");
      assert.equal((await admin.query("SELECT value FROM platform_settings WHERE key='waitlist_collection_active'")).rows[0].value, false);
    });

    await t.test("administration needs a platform session AND the WAITLIST_ADMIN scope; the collection switch cannot be changed by any API", async () => {
      assert.equal((await h.request("GET", "/api/platform/waitlist")).status, 401);
      assert.equal((await h.request("GET", "/api/platform/waitlist", undefined, tenant)).status, 401, "a tenant session is not a platform session");
      assert.equal((await preq("GET", "/api/platform/waitlist")).data.error, "SCOPE_REQUIRED", "a platform admin without the scope is refused");
      await admin.query("INSERT INTO platform_admin_scopes(user_id,scope) VALUES($1,'WAITLIST_ADMIN'),($2,'WAITLIST_ADMIN')", [root.user_id, lite.user_id]);
      assert.equal((await preq("GET", "/api/platform/waitlist")).status, 200);
      assert.deepEqual((await preq("PATCH", "/api/platform/settings", { waitlist_collection_active: true })).data, {}, "the switch is not an API setting: the request is ignored");
      assert.equal((await admin.query("SELECT value FROM platform_settings WHERE key='waitlist_collection_active'")).rows[0].value, false);
      assert.equal((await preq("POST", "/api/platform/privacy-notices", { purpose: "WAITLIST_PROCESSING", body: "x" }, S)).status, 403, "support cannot write");
      const draft = (await preq("POST", "/api/platform/privacy-notices", { purpose: "WAITLIST_PROCESSING", body: "ประกาศความเป็นส่วนตัวสังเคราะห์สำหรับทดสอบเท่านั้น" })).data;
      assert.equal(draft.version, 1);
      assert.equal((await pub("GET", "/api/public/waitlist/config")).data.open, false, "a draft notice is not public");
      await preq("POST", `/api/platform/privacy-notices/${draft.id}/activate`, {});
      const mk = (await preq("POST", "/api/platform/privacy-notices", { purpose: "WAITLIST_MARKETING", body: "ขอความยินยอมรับข่าวสารแยกต่างหากสังเคราะห์" })).data;
      await preq("POST", `/api/platform/privacy-notices/${mk.id}/activate`, {});
      assert.deepEqual((await pub("GET", "/api/public/waitlist/config")).data, { open: false, reason: "COLLECTION_NOT_ACTIVE" }, "notices alone do not open collection");
    });

    await admin.query("UPDATE platform_settings SET value='true' WHERE key='waitlist_collection_active'"); // owner switch, isolated synthetic test database only

    await t.test("open: the form shows the active notices; consent, version and contact are validated", async () => {
      const baseline = await count("SELECT count(*)::int n FROM waitlist_entries");
      const cfg = (await pub("GET", "/api/public/waitlist/config")).data;
      assert.equal(cfg.open, true);
      assert.equal(cfg.processing_notice.version, 1);
      assert.equal(cfg.marketing_notice.version, 1);
      assert.equal((await pub("POST", "/api/public/waitlist", form({ consent_processing: false }))).data.error, "CONSENT_REQUIRED");
      assert.equal((await pub("POST", "/api/public/waitlist", form({ notice_version: 7 }))).data.error, "NOTICE_OUTDATED");
      assert.equal((await pub("POST", "/api/public/waitlist", form({ contact: "not a contact" }))).data.error, "INVALID_WAITLIST_ENTRY");
      assert.equal((await pub("POST", "/api/public/waitlist", form({ kind: "CUSTOMER" }))).status, 400);
      assert.equal((await pub("POST", "/api/public/waitlist", form({ consent_marketing: true }))).data.error, "NOTICE_OUTDATED", "marketing consent needs the marketing notice version");
      assert.equal(await count("SELECT count(*)::int n FROM waitlist_entries"), baseline, "invalid submissions store nothing");
    });

    await t.test("contact proof is bound, expires, and can be used only once within the attempt budget", async () => {
      const route = "/api/public/waitlist", body = form();
      const submit = extra => h.request("POST", route, { ...body, ...extra });
      const issue = async () => (await submit({})).data.challenge_id;
      const challenge_id = await issue(), code = mailbox.codeFor(challenge_id);
      assert.match(code, /^\d{6}$/);
      const wrong = code === "000000" ? "000001" : "000000";
      assert.equal((await submit({ ...form(), challenge_id, code })).data.error, "INVALID_CODE");
      for (let i = 0; i < 5; i++) assert.equal((await submit({ challenge_id, code: wrong })).data.error, "INVALID_CODE");
      assert.equal((await submit({ challenge_id, code })).data.error, "INVALID_CODE");
      const expired = await issue();
      await admin.query("UPDATE waitlist_challenges SET expires_at=now() WHERE id=$1", [expired]);
      assert.equal((await submit({ challenge_id: expired, code: mailbox.codeFor(expired) })).data.error, "INVALID_CODE");
      const good = await issue(), proof = { challenge_id: good, code: mailbox.codeFor(good) };
      assert.equal((await submit(proof)).status, 201);
      assert.equal((await submit(proof)).data.error, "INVALID_CODE");
      await admin.query("DELETE FROM auth_limits");
    });

    await t.test("provider loss closes the form and pending proof immediately", async () => {
      const body = form(), route = "/api/public/waitlist";
      const issued = await h.request("POST", route, body);
      const challenge_id = issued.data.challenge_id, code = mailbox.codeFor(challenge_id);
      mailbox.close();
      try {
        assert.deepEqual((await h.request("GET", route + "/config")).data, { open: false, reason: "OTP_PROVIDER_NOT_CONFIGURED" });
        assert.equal((await h.request("POST", route, { ...body, challenge_id, code })).data.error, "OTP_PROVIDER_NOT_CONFIGURED");
      } finally { mailbox = makeMailbox(); }
    });
    let first, firstCode;
    await t.test("join: processing consent only by default; marketing consent is separate and optional; source is sanitized", async () => {
      const r = await pub("POST", "/api/public/waitlist", form({ name: "ช่างสมชาย", contact: "081-222-3333", source: { utm_source: "facebook", utm_campaign: "founding", utm_medium: "<script>", evil: "x" } }));
      assert.equal(r.status, 201);
      assert.match(r.data.manage_code, /^[A-Za-z0-9_-]{20,}$/);
      assert.match(r.data.ref_code, /^[A-Z0-9]{8}$/);
      firstCode = r.data.manage_code;
      first = (await admin.query("SELECT * FROM waitlist_entries WHERE ref_code=$1", [r.data.ref_code])).rows[0];
      assert.equal(first.contact_value, "0812223333");
      assert.deepEqual(first.source, { utm_source: "facebook", utm_campaign: "founding" });
      assert.notEqual(first.manage_token_hash, firstCode, "the manage code is stored only as a hash");
      const consents = (await admin.query("SELECT purpose,status FROM waitlist_consents WHERE entry_id=$1", [first.id])).rows;
      assert.deepEqual(consents, [{ purpose: "WAITLIST_PROCESSING", status: "GRANTED" }], "no marketing consent unless explicitly given");
      const withMarketing = await pub("POST", "/api/public/waitlist", form({ consent_marketing: true, marketing_notice_version: 1, kind: "BUSINESS" }));
      assert.equal(withMarketing.status, 201);
      assert.equal(await count("SELECT count(*)::int n FROM waitlist_consents WHERE purpose='WAITLIST_MARKETING' AND status='GRANTED'"), 1);
    });

    await t.test("deduplication never reveals an existing contact and creates no second record; honeypot stores nothing", async () => {
      const again = await pub("POST", "/api/public/waitlist", form({ contact: "+66 81 222 3333" }));
      assert.equal(again.status, 201);
      assert.deepEqual(again.data, { accepted: true }, "repeat proof cannot replace the original management code");
      const firstAttempt = await h.request("POST", "/api/public/waitlist", form({ contact: first.contact_value }));
      const freshAttempt = await h.request("POST", "/api/public/waitlist", form());
      for (const attempt of [firstAttempt, freshAttempt]) {
        assert.equal(attempt.status, 202);
        assert.deepEqual(Object.keys(attempt.data), ["challenge_id"]);
      }
      assert.equal(await count("SELECT count(*)::int n FROM waitlist_entries WHERE contact_hash=$1", [first.contact_hash]), 1);
      const before = await count("SELECT count(*)::int n FROM waitlist_entries");
      assert.deepEqual((await pub("POST", "/api/public/waitlist", form({ website: "http://spam.example" }))).data, { accepted: true });
      assert.equal(await count("SELECT count(*)::int n FROM waitlist_entries"), before);
    });

    await t.test("referral attribution: a valid code links the new entry; unknown or malformed codes are ignored; a code never changes after the fact", async () => {
      const r = await pub("POST", "/api/public/waitlist", form({ ref: first.ref_code }));
      const child = (await admin.query("SELECT referred_by FROM waitlist_entries WHERE ref_code=$1", [r.data.ref_code])).rows[0];
      assert.equal(child.referred_by, first.id);
      const stray = await pub("POST", "/api/public/waitlist", form({ ref: "ZZZZZZZZ" }));
      assert.equal((await admin.query("SELECT referred_by FROM waitlist_entries WHERE ref_code=$1", [stray.data.ref_code])).rows[0].referred_by, null);
      const repeat = await pub("POST", "/api/public/waitlist", form({ contact: "081 222 3333", ref: r.data.ref_code }));
      assert.equal(repeat.data.manage_code, undefined);
      assert.equal((await admin.query("SELECT referred_by FROM waitlist_entries WHERE id=$1", [first.id])).rows[0].referred_by, null, "no circular or retroactive referral");
    });

    await t.test("anti-spam: per-address and per-contact limits", async () => {
      await admin.query("DELETE FROM auth_limits");
      const c = `${randomUUID().slice(0, 8)}@example.test`;
      const codes = [];
      for (let i = 0; i < 7; i++) codes.push((await pub("POST", "/api/public/waitlist", form({ contact: c }))).status);
      assert.deepEqual(codes, [201, 201, 201, 201, 201, 429, 429], "five attempts per contact per day");
      await admin.query("DELETE FROM auth_limits");
      let limited = 0;
      for (let i = 0; i < 24; i++) if ((await pub("POST", "/api/public/waitlist", form())).status === 429) limited++;
      assert.ok(limited >= 3, `the per-address limit throttled ${limited} requests`);
      await admin.query("DELETE FROM auth_limits");
    });

    await t.test("data-subject rights by manage code: export, marketing withdrawal and re-grant (history kept), deletion erases personal data", async () => {
      const m = (action, extra = {}) => pub("POST", "/api/public/waitlist/manage", { manage_code: firstCode, action, ...extra });
      const ex = (await m("export")).data;
      assert.equal(ex.entry.contact, "0812223333");
      assert.equal(ex.marketing_consent, false);
      assert.equal(ex.referrals_made, 1);
      assert.equal((await m("grant_marketing", { notice_version: 9 })).data.error, "NOTICE_OUTDATED");
      assert.equal((await m("grant_marketing", { notice_version: 1 })).data.marketing_consent, true);
      assert.equal((await m("withdraw_marketing")).data.marketing_consent, false);
      const hist = (await m("export")).data.consents.map((c) => `${c.purpose}:${c.status}:${c.via}`);
      assert.deepEqual(hist, ["WAITLIST_PROCESSING:GRANTED:FORM", "WAITLIST_MARKETING:GRANTED:MANAGE", "WAITLIST_MARKETING:WITHDRAWN:MANAGE"], "consent history is appended, never rewritten");
      assert.equal((await pub("POST", "/api/public/waitlist/manage", { manage_code: "x".repeat(30), action: "export" })).status, 404);
      assert.equal((await pub("POST", "/api/public/waitlist/manage", { manage_code: firstCode, action: "drop table" })).status, 400);
      assert.deepEqual((await m("delete")).data, { deleted: true });
      const gone = (await admin.query("SELECT display_name,contact_value,contact_hash,manage_token_hash,province,erased_at FROM waitlist_entries WHERE id=$1", [first.id])).rows[0];
      assert.deepEqual([gone.display_name, gone.contact_value, gone.contact_hash, gone.manage_token_hash, gone.province], [null, null, null, null, null]);
      assert.ok(gone.erased_at);
      assert.equal((await m("export")).status, 404, "the manage code stops working");
      await assert.rejects(admin.query("UPDATE waitlist_consents SET status='GRANTED' WHERE entry_id=$1", [first.id]), /append|immutable|HISTORY/i, "consent history is append-only");
      assert.equal((await pub("POST", "/api/public/waitlist", form({ contact: "081-222-3333" }))).data.manage_code?.length > 20, true, "after erasure the person can register again");
    });

    await t.test("platform administration: list with contact data for scope holders, status changes, erase on request, analytics from stored records", async () => {
      const list = (await preq("GET", "/api/platform/waitlist")).data;
      assert.ok(list.length >= 5);
      assert.ok(list.every((e) => e.contact_value && e.created_at));
      assert.equal(list.some((e) => e.id === first.id), false, "erased entries are not listed");
      assert.equal((await preq("POST", `/api/platform/waitlist/${list[0].id}/status`, { status: "CONTACTED" }, S)).status, 403, "support is read-only");
      assert.equal((await preq("POST", `/api/platform/waitlist/${list[0].id}/status`, { status: "BOGUS" })).status, 400);
      assert.equal((await preq("POST", `/api/platform/waitlist/${list[0].id}/status`, { status: "CONTACTED" })).data.status, "CONTACTED");
      assert.equal((await preq("GET", "/api/platform/waitlist?status=CONTACTED")).data.length, 1);
      const victim = list[1];
      assert.deepEqual((await preq("POST", `/api/platform/waitlist/${victim.id}/erase`, { reason: "คำขอ" })).data, { erased: true });
      const a = (await preq("GET", "/api/platform/acquisition/analytics", undefined, S)).data;
      const live = await count("SELECT count(*)::int n FROM waitlist_entries WHERE erased_at IS NULL");
      assert.equal(a.totals.entries, live, "analytics equal the stored, non-erased records");
      assert.equal(a.by_kind.reduce((x, r) => x + r.n, 0), live);
      assert.ok(a.by_source.some((r) => r.utm_source === "facebook"));
      assert.equal(a.referrals, await count("SELECT count(*)::int n FROM waitlist_entries WHERE referred_by IS NOT NULL AND erased_at IS NULL"));
      assert.equal(JSON.stringify(a).includes("@example.test"), false, "analytics carry no personal data");
      assert.match(a.definitions, /No conversion or forecast/);
      assert.equal((await preq("GET", "/api/platform/acquisition/settings")).data.real_billing_enabled, false);
    });

    await t.test("isolation: tenant and anonymous database contexts cannot read waitlist data", async () => {
      assert.equal((await h.tenantTx(tenant, (c) => c.query("SELECT count(*)::int n FROM waitlist_entries"))).rows[0].n, 0);
      assert.equal((await h.tenantTx(tenant, (c) => c.query("SELECT count(*)::int n FROM privacy_notices"))).rows[0].n, 0);
      await assert.rejects(h.tenantTx(tenant, (c) => c.query("INSERT INTO waitlist_entries(kind,display_name,contact_kind,contact_value,contact_hash,ref_code) VALUES('BUSINESS','x','EMAIL','a@b.test',repeat('a',64),'AAAAAAAA')")));
      await admin.query("UPDATE platform_settings SET value='false' WHERE key='waitlist_collection_active'");
      assert.ok(await count("SELECT count(*)::int n FROM waitlist_switch_history WHERE new_value='false'::jsonb"));
      assert.equal((await pub("POST", "/api/public/waitlist", form())).data.error, "COLLECTION_NOT_ACTIVE", "switching the owner flag off closes the form immediately");
    });
  } finally {
    await admin.query("UPDATE platform_settings SET value='false' WHERE key='waitlist_collection_active'").catch(() => {});
    await admin.end();
    mailbox.close();
    await h.close();
  }
});
