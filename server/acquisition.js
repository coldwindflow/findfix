"use strict";
// M06 Phase A: pre-launch acquisition. A public waitlist (INACTIVE until the owner switches waitlist_collection_active on), privacy notices, separate optional marketing consent with history,
// source and referral attribution, duplicate prevention without revealing existing contacts, anti-spam, data-subject export/withdrawal/deletion through a one-time manage code, and platform
// administration restricted by the WAITLIST_ADMIN scope. The active OTP adapter must confirm contact control before enrollment.
const crypto = require("node:crypto");
const { fail, text, uuid, hash, token } = require("./lib");
const { signedContext } = require("./security-context");
const { rateLimit } = require("./auth");
const { idHash } = require("./cdp");
const { otp } = require("./integrations");

// Anti-abuse limits are operational safeguards, not commercial policy.
const IP_PER_HOUR = 20, CONTACT_PER_DAY = 5, MANAGE_PER_HOUR = 30;
const APPLICANT_KINDS = ["TECHNICIAN", "BUSINESS", "CORPORATE_CUSTOMER", "CONSUMER"];
const OTP_DAILY_CAP = () => { const n = Number(process.env.N0_OTP_DAILY_CAP); return Number.isInteger(n) && n >= 1 && n <= 100000 ? n : 300; };
const SOURCE_KEYS = ["utm_source", "utm_medium", "utm_campaign", "variant"];
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const refCode = () => Array.from(crypto.randomBytes(8), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");

function normalizeContact(raw) {
  const v = String(raw ?? "").trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && v.length <= 254) return { kind: "EMAIL", value: v.toLowerCase() };
  if (!/^[+()\d .-]+$/.test(v)) return null;
  let d = v.replace(/\D/g, "");
  if (d.startsWith("66") && d.length >= 11) d = "0" + d.slice(2);
  if (/^0\d{8,9}$/.test(d)) return { kind: "PHONE", value: d };
  return null;
}
function clientKey(ip) {
  let v = String(ip || "unknown").toLowerCase();
  if (v.startsWith("::ffff:") && v.includes(".")) v = v.slice(7);
  if (!v.includes(":")) return v;
  const [head, tail = ""] = v.split("::");
  const a = head ? head.split(":") : [], b = tail ? tail.split(":") : [];
  const full = v.includes("::") ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b] : a;
  return full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}
const cleanSource = (s) => Object.fromEntries(SOURCE_KEYS.filter((k) => typeof s?.[k] === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(s[k])).map((k) => [k, s[k]]));
const system = (c) => signedContext(c, {}, { kind: "system", scope: "waitlist" });
const flag = async (c, key) => (await c.query("SELECT value FROM platform_settings WHERE key=$1", [key])).rows[0]?.value === true;
const activeNotices = async (c) => Object.fromEntries((await c.query("SELECT id,purpose,version,locale,body FROM privacy_notices WHERE status='ACTIVE'")).rows.map((n) => [n.purpose, n]));

async function withdrawAdminConsents(client, entryId) {
  await client.query("INSERT INTO waitlist_consents(entry_id,purpose,status,via) SELECT $1,purpose,'WITHDRAWN','ADMIN' FROM (SELECT DISTINCT ON (purpose) purpose,status FROM waitlist_consents WHERE entry_id=$1 ORDER BY purpose,seq DESC) current_consent WHERE status='GRANTED'", [entryId]);
}

function collectionBlocker(open, notices, trust) {
  if (!open) return "COLLECTION_NOT_ACTIVE";
  // The Beta guard refuses every real contact, so a form that looked open here could only fail at submit: report it closed instead.
  if (trust && trust.testData) return "TEST_ENVIRONMENT";
  if (!notices.WAITLIST_PROCESSING) return "PRIVACY_NOTICE_NOT_ACTIVE";
  if (!/^[a-f0-9]{64}$/.test(process.env.TRACKING_LINK_KEY || "")) return "CONTACT_HASH_KEY_REQUIRED";
  if (otp.state().state !== "ready") return "OTP_PROVIDER_NOT_CONFIGURED";
  return null;
}

function installPublicWaitlist(app, db, trust) {
  const wrap = (fn) => async (req, res, next) => { try { await fn(req, res); } catch (e) { next(e); } };
  app.get("/api/public/waitlist/config", wrap(async (req, res) => {
    const out = await db.tx(null, async (c) => {
      await system(c);
      const open = await flag(c, "waitlist_collection_active"), n = await activeNotices(c);
      const reason = collectionBlocker(open, n, trust);
      return !reason
        ? { open: true, applicant_kinds: APPLICANT_KINDS, contact_kinds: otp.contactKinds(), processing_notice: { version: n.WAITLIST_PROCESSING.version, body: n.WAITLIST_PROCESSING.body }, marketing_notice: n.WAITLIST_MARKETING ? { version: n.WAITLIST_MARKETING.version, body: n.WAITLIST_MARKETING.body } : null }
        : { open: false, reason };
    });
    res.json(out);
  }));
  app.post("/api/public/waitlist", wrap(async (req, res) => {
    const b = req.body || {};
    // Honeypot: bots fill the hidden field; they receive the same success shape and nothing is stored.
    if (typeof b.website === "string" && b.website !== "") return res.status(202).json({ accepted: true });
    await rateLimit(db.pool, b.challenge_id ? `waitlist:proof:${clientKey(req.ip)}` : `waitlist:ip:${clientKey(req.ip)}`, b.challenge_id ? MANAGE_PER_HOUR : IP_PER_HOUR, 3600, "TOO_MANY_REQUESTS");
    const contact = normalizeContact(b.contact);
    const kind = b.kind;
    if (!APPLICANT_KINDS.includes(kind) || !contact) fail(400, "INVALID_WAITLIST_ENTRY");
    const name = text(b.name, 120);
    const province = b.province ? text(b.province, 60) : null, trade = b.trade ? text(b.trade, 60) : null;
    if (b.consent_processing !== true) fail(400, "CONSENT_REQUIRED");
    const out = await db.tx(null, async (c) => {
      await system(c);
      await c.query("SELECT pg_advisory_xact_lock_shared(548001)");
      const n = await activeNotices(c);
      const reason = collectionBlocker(await flag(c, "waitlist_collection_active"), n, trust);
      if (reason) fail(reason === "COLLECTION_NOT_ACTIVE" ? 403 : reason === "CONTACT_HASH_KEY_REQUIRED" ? 503 : 409, reason);
      if (Number(b.notice_version) !== n.WAITLIST_PROCESSING.version) fail(409, "NOTICE_OUTDATED");
      if (!otp.contactKinds().includes(contact.kind)) fail(400, "CONTACT_KIND_NOT_SUPPORTED");
      const marketing = b.consent_marketing === true;
      if (marketing && (!n.WAITLIST_MARKETING || Number(b.marketing_notice_version) !== n.WAITLIST_MARKETING.version)) fail(409, "NOTICE_OUTDATED");
      const cHash = idHash("WAITLIST:" + contact.kind, contact.value);
      if (!b.challenge_id) {
        await rateLimit(c, "waitlist:contact:" + cHash, CONTACT_PER_DAY, 86400, "TOO_MANY_REQUESTS");
        await rateLimit(c, "waitlist:otp:global", OTP_DAILY_CAP(), 86400, "OTP_CAPACITY_REACHED");
        const id = crypto.randomUUID(), code = String(crypto.randomInt(1000000)).padStart(6, "0");
        await c.query("DELETE FROM waitlist_challenges WHERE expires_at<=now()");
        await c.query("INSERT INTO waitlist_challenges(id,contact_hash,code_hash) VALUES($1,$2,$3)", [id, cHash, idHash("WAITLIST_PROOF:" + id, code)]);
        await otp.send({ to: contact.value, kind: contact.kind, code, challenge_id: id, purpose: "waitlist_contact" });
        return { challenge_id: id };
      }
      const id = uuid(b.challenge_id);
      if (!/^\d{6}$/.test(b.code || "")) fail(400, "INVALID_CODE");
      const match = await c.query("UPDATE waitlist_challenges SET attempts=attempts+1 WHERE id=$1 AND contact_hash=$2 AND attempts<5 AND expires_at>now() RETURNING code_hash=$3 AS valid", [id, cHash, idHash("WAITLIST_PROOF:" + id, b.code)]);
      if (!match.rows[0]?.valid) return { error: "INVALID_CODE" };
      await c.query("DELETE FROM waitlist_challenges WHERE id=$1", [id]);
      let referredBy = null;
      if (typeof b.ref === "string" && /^[A-Z0-9]{8}$/.test(b.ref)) referredBy = (await c.query("SELECT id FROM waitlist_entries WHERE ref_code=$1 AND erased_at IS NULL", [b.ref])).rows[0]?.id ?? null;
      const manage = token();
      const receipt = code => ({ accepted: true, ref_code: code, manage_code: manage });
      let created = null;
      for (let i = 0; i < 5 && !created; i++) {
        await c.query("SAVEPOINT w");
        try {
          const r = await c.query("INSERT INTO waitlist_entries(kind,display_name,contact_kind,contact_value,contact_hash,province,trade,source,ref_code,referred_by,manage_token_hash) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(contact_hash) DO NOTHING RETURNING id,ref_code",
            [kind, name, contact.kind, contact.value, cHash, province, trade, cleanSource(b.source), refCode(), referredBy, hash(manage)]);
          await c.query("RELEASE SAVEPOINT w");
          if (!r.rowCount) return { accepted: true }; // Confirmed contact. The original manage code remains in force.
          created = r.rows[0];
        } catch (e) {
          await c.query("ROLLBACK TO SAVEPOINT w");
          if (!(e.code === "23505" && /ref_code/.test(e.constraint || ""))) throw e;
        }
      }
      if (!created) fail(500, "INTERNAL_ERROR");
      await c.query("INSERT INTO waitlist_consents(entry_id,purpose,status,notice_id,via) VALUES($1,'WAITLIST_PROCESSING','GRANTED',$2,'FORM')", [created.id, n.WAITLIST_PROCESSING.id]);
      if (marketing) await c.query("INSERT INTO waitlist_consents(entry_id,purpose,status,notice_id,via) VALUES($1,'WAITLIST_MARKETING','GRANTED',$2,'FORM')", [created.id, n.WAITLIST_MARKETING.id]);
      await c.query("INSERT INTO waitlist_events(entry_id,action,actor,detail) VALUES($1,'joined','SUBJECT',$2)", [created.id, { referred: !!referredBy, marketing }]);
      return receipt(created.ref_code);
    });
    res.set("Cache-Control", "no-store").status(out.error ? 400 : out.challenge_id ? 202 : 201).json(out);
  }));
  // Data-subject rights by manage code (no account, no email is sent).
  app.post("/api/public/waitlist/manage", wrap(async (req, res) => {
    await rateLimit(db.pool, `waitlist:manage:${clientKey(req.ip)}`, MANAGE_PER_HOUR, 3600, "TOO_MANY_REQUESTS");
    const code = typeof req.body?.manage_code === "string" ? req.body.manage_code : "";
    const action = req.body?.action;
    if (!/^[A-Za-z0-9_-]{20,80}$/.test(code) || !["export", "withdraw_marketing", "grant_marketing", "delete"].includes(action)) fail(400, "INVALID_REQUEST");
    const out = await db.tx(null, async (c) => {
      await system(c);
      const e = (await c.query("SELECT * FROM waitlist_entries WHERE manage_token_hash=$1 AND erased_at IS NULL FOR UPDATE", [hash(code)])).rows[0];
      if (!e) fail(404, "NOT_FOUND");
      const consents = async () => (await c.query("SELECT purpose,status,via,at,(SELECT version FROM privacy_notices n WHERE n.id=k.notice_id) AS notice_version FROM waitlist_consents k WHERE entry_id=$1 ORDER BY seq", [e.id])).rows;
      const current = (rows, purpose) => rows.filter((r) => r.purpose === purpose).at(-1)?.status === "GRANTED";
      if (action === "export") {
        await c.query("INSERT INTO waitlist_events(entry_id,action,actor) VALUES($1,'exported','SUBJECT')", [e.id]);
        const history = await consents();
        return { entry: { kind: e.kind, name: e.display_name, contact: e.contact_value, province: e.province, trade: e.trade, status: e.status, source: e.source, created_at: e.created_at, ref_code: e.ref_code }, referrals_made: (await c.query("SELECT count(*)::int n FROM waitlist_entries WHERE referred_by=$1 AND erased_at IS NULL", [e.id])).rows[0].n, consents: history, marketing_consent: current(history, "WAITLIST_MARKETING") };
      }
      if (action === "delete") {
        await c.query("UPDATE waitlist_entries SET display_name=NULL,contact_value=NULL,contact_hash=NULL,manage_token_hash=NULL,province=NULL,trade=NULL,source='{}',erased_at=now() WHERE id=$1", [e.id]);
        if (current(await consents(), "WAITLIST_MARKETING")) await c.query("INSERT INTO waitlist_consents(entry_id,purpose,status,via) VALUES($1,'WAITLIST_MARKETING','WITHDRAWN','MANAGE')", [e.id]);
        await c.query("INSERT INTO waitlist_consents(entry_id,purpose,status,via) VALUES($1,'WAITLIST_PROCESSING','WITHDRAWN','MANAGE')", [e.id]);
        await c.query("INSERT INTO waitlist_events(entry_id,action,actor) VALUES($1,'erased','SUBJECT')", [e.id]);
        return { deleted: true };
      }
      if (action === "grant_marketing") {
        await c.query("SELECT pg_advisory_xact_lock_shared(548001)");
        if (!(await flag(c, "waitlist_collection_active"))) fail(403, "COLLECTION_NOT_ACTIVE");
        const n = (await activeNotices(c)).WAITLIST_MARKETING;
        if (!n) fail(409, "PRIVACY_NOTICE_NOT_ACTIVE");
        if (Number(req.body.notice_version) !== n.version) fail(409, "NOTICE_OUTDATED");
        if (!current(await consents(), "WAITLIST_MARKETING")) await c.query("INSERT INTO waitlist_consents(entry_id,purpose,status,notice_id,via) VALUES($1,'WAITLIST_MARKETING','GRANTED',$2,'MANAGE')", [e.id, n.id]);
        return { marketing_consent: true };
      }
      if (current(await consents(), "WAITLIST_MARKETING")) await c.query("INSERT INTO waitlist_consents(entry_id,purpose,status,via) VALUES($1,'WAITLIST_MARKETING','WITHDRAWN','MANAGE')", [e.id]);
      await c.query("INSERT INTO waitlist_events(entry_id,action,actor) VALUES($1,'marketing_withdrawn','SUBJECT')", [e.id]);
      return { marketing_consent: false };
    });
    res.set("Cache-Control", "no-store").json(out);
  }));
}

const needScope = async (client, scope) => { if (!(await client.query("SELECT public.has_platform_scope($1) AS ok", [scope])).rows[0].ok) fail(403, "SCOPE_REQUIRED"); };
function installPlatformAcquisition(proute, audit, trust) {
  const read = ["admin", "support"], write = ["admin"], S = "WAITLIST_ADMIN";
  proute("get", "/api/platform/acquisition/settings", read, async (client) => {
    await needScope(client, S);
    const rows = (await client.query("SELECT key,value FROM platform_settings WHERE key IN ('waitlist_collection_active','founding_applications_open','public_directory_active','policy_governance_active','real_billing_enabled')")).rows;
    const configured = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    // FF-PUBLIC-TRUST-001: a switch is the owner's intent; what the public can actually do also depends on the gates behind it. Both are reported,
    // with the same rules the public endpoints use, so the console never says "open" for something the public sees as closed.
    const waitlistReason = collectionBlocker(configured.waitlist_collection_active === true, await activeNotices(client), trust);
    // the same definer function the public endpoint uses (switch AND an open program), so the two can never disagree
    const foundingOpen = (await client.query("SELECT 1 FROM public.founding_public_stats()")).rowCount > 0;
    const foundingReason = foundingOpen ? null : configured.founding_applications_open !== true ? "SWITCH_OFF" : "NO_OPEN_PROGRAM";
    const directoryOpen = (await client.query("SELECT public.public_directory_open() AS o")).rows[0].o;
    return { ...configured,
      effective: { waitlist: { open: !waitlistReason, reason: waitlistReason }, founding: { open: !foundingReason, reason: foundingReason }, directory: { open: directoryOpen, reason: directoryOpen ? null : "SWITCH_OFF", test_data: Boolean(trust && trust.testData) } },
      test_environment: Boolean(trust && trust.testData),
      note: "These switches are owner-only and cannot be changed through any API. \"effective\" is what the public sees." };
  });
  proute("get", "/api/platform/privacy-notices", read, async (client) => { await needScope(client, S); return (await client.query("SELECT id,purpose,version,locale,body,status,created_at,activated_at FROM privacy_notices ORDER BY purpose,version DESC")).rows; });
  proute("post", "/api/platform/privacy-notices", write, async (client, req, ctx) => {
    await needScope(client, S);
    if (!["WAITLIST_PROCESSING", "WAITLIST_MARKETING"].includes(req.body.purpose)) fail(400, "INVALID_PURPOSE");
    await client.query("SELECT pg_advisory_xact_lock(548001)");
    const next = (await client.query("SELECT COALESCE(max(version),0)+1 AS v FROM privacy_notices WHERE purpose=$1", [req.body.purpose])).rows[0].v;
    const r = await client.query("INSERT INTO privacy_notices(purpose,version,body,created_by) VALUES($1,$2,$3,$4) RETURNING id,version,status", [req.body.purpose, next, text(req.body.body, 8000), ctx.user_id]);
    await audit(client, ctx, "privacy_notice.drafted", null, { purpose: req.body.purpose, version: next });
    return r.rows[0];
  });
  proute("post", "/api/platform/privacy-notices/:id/activate", write, async (client, req, ctx) => {
    await needScope(client, S);
    await client.query("SELECT pg_advisory_xact_lock(548001)");
    const n = (await client.query("SELECT * FROM privacy_notices WHERE id=$1 FOR UPDATE", [uuid(req.params.id)])).rows[0];
    if (!n || n.status !== "DRAFT") fail(409, "NOTICE_STATE_INVALID");
    await client.query("UPDATE privacy_notices SET status='RETIRED' WHERE purpose=$1 AND status='ACTIVE'", [n.purpose]);
    await client.query("UPDATE privacy_notices SET status='ACTIVE',activated_by=$2,activated_at=now() WHERE id=$1", [n.id, ctx.user_id]);
    await audit(client, ctx, "privacy_notice.activated", null, { purpose: n.purpose, version: n.version });
    return { id: n.id, status: "ACTIVE", note: "Activating a notice does not open collection: that switch is owner-only." };
  });
  proute("get", "/api/platform/waitlist", read, async (client, req) => {
    await needScope(client, S);
    const rows = (await client.query(`SELECT e.id,e.kind,e.display_name,e.contact_kind,e.contact_value,e.province,e.trade,e.status,e.source,e.created_at,
        (SELECT count(*)::int FROM waitlist_entries r WHERE r.referred_by=e.id AND r.erased_at IS NULL) AS referrals,
        COALESCE((SELECT status='GRANTED' FROM waitlist_consents k WHERE k.entry_id=e.id AND k.purpose='WAITLIST_MARKETING' ORDER BY seq DESC LIMIT 1),false) AS marketing_consent
      FROM waitlist_entries e WHERE e.erased_at IS NULL AND ($1::text IS NULL OR e.status=$1) AND ($2::text IS NULL OR e.kind=$2) ORDER BY e.created_at DESC LIMIT 500`, [req.query.status ? String(req.query.status) : null, req.query.kind ? String(req.query.kind) : null])).rows;
    return rows;
  });
  proute("post", "/api/platform/waitlist/:id/status", write, async (client, req, ctx) => {
    await needScope(client, S);
    if (!["NEW", "CONTACTED", "INVITED", "CLOSED"].includes(req.body.status)) fail(400, "INVALID_STATUS");
    const r = await client.query("UPDATE waitlist_entries SET status=$2 WHERE id=$1 AND erased_at IS NULL RETURNING id", [uuid(req.params.id), req.body.status]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await client.query("INSERT INTO waitlist_events(entry_id,action,actor,actor_id,detail) VALUES($1,'status_changed','PLATFORM',$2,$3)", [r.rows[0].id, ctx.user_id, { status: req.body.status }]);
    return { id: r.rows[0].id, status: req.body.status };
  });
  proute("post", "/api/platform/waitlist/export", write, async (client, req, ctx) => {
    await needScope(client, S);
    const kind = req.body.kind ? String(req.body.kind) : null;
    if (kind && !APPLICANT_KINDS.includes(kind)) fail(400, "INVALID_KIND");
    const rows = (await client.query(`SELECT e.id,e.kind,e.display_name,e.contact_kind,e.contact_value,e.province,e.trade,e.status,e.source,e.ref_code,e.created_at,
        COALESCE((SELECT status='GRANTED' FROM waitlist_consents k WHERE k.entry_id=e.id AND k.purpose='WAITLIST_MARKETING' ORDER BY seq DESC LIMIT 1),false) AS marketing_consent
      FROM waitlist_entries e WHERE e.erased_at IS NULL AND ($1::text IS NULL OR e.kind=$1) ORDER BY e.created_at LIMIT 5000`, [kind])).rows;
    await audit(client, ctx, "waitlist.export", null, { count: rows.length, kind });
    return { exported_at: new Date().toISOString(), count: rows.length, rows, note: "Contains personal data. Handle under the approved privacy notice and retention period." };
  });
  // Erasure on a verified request (the subject's manage code is the normal route; this is for requests received another way).
  proute("post", "/api/platform/waitlist/:id/erase", write, async (client, req, ctx) => {
    await needScope(client, S);
    const e = (await client.query("SELECT id FROM waitlist_entries WHERE id=$1 AND erased_at IS NULL FOR UPDATE", [uuid(req.params.id)])).rows[0];
    if (!e) fail(404, "NOT_FOUND");
    await client.query("UPDATE waitlist_entries SET display_name=NULL,contact_value=NULL,contact_hash=NULL,manage_token_hash=NULL,province=NULL,trade=NULL,source='{}',erased_at=now() WHERE id=$1", [e.id]);
    await withdrawAdminConsents(client, e.id);
    await client.query("INSERT INTO waitlist_events(entry_id,action,actor,actor_id,detail) VALUES($1,'erased','PLATFORM',$2,$3)", [e.id, ctx.user_id, { reason: text(req.body.reason, 200) }]);
    return { erased: true };
  });
  proute("post", "/api/platform/waitlist/purge", write, async (client, req, ctx) => {
    await needScope(client, S);
    const days = Number(req.body.older_than_days);
    if (!Number.isInteger(days) || days < 1 || days > 3650) fail(400, "RETENTION_PERIOD_REQUIRED"); // no default: the Founder sets the retention period
    const statuses = Array.isArray(req.body.statuses) && req.body.statuses.length ? req.body.statuses : ["CLOSED"];
    if (statuses.some((s) => !["NEW", "CONTACTED", "INVITED", "CLOSED"].includes(s))) fail(400, "INVALID_STATUS");
    await client.query("DELETE FROM waitlist_challenges WHERE expires_at<=now()");
    const ids = (await client.query("SELECT id FROM waitlist_entries WHERE erased_at IS NULL AND status=ANY($1::text[]) AND created_at<now()-$2::int*interval '1 day' FOR UPDATE", [statuses, days])).rows.map((r) => r.id);
    for (const id of ids) {
      await client.query("UPDATE waitlist_entries SET display_name=NULL,contact_value=NULL,contact_hash=NULL,manage_token_hash=NULL,province=NULL,trade=NULL,source='{}',erased_at=now() WHERE id=$1", [id]);
      await withdrawAdminConsents(client, id);
      await client.query("INSERT INTO waitlist_events(entry_id,action,actor,actor_id,detail) VALUES($1,'retention_purged','PLATFORM',$2,$3)", [id, ctx.user_id, { older_than_days: days }]);
    }
    await audit(client, ctx, "waitlist.retention_purge", null, { count: ids.length, days, statuses });
    return { purged: ids.length, older_than_days: days, statuses };
  });
  // Acquisition analytics: counts of real stored records only; no projection or conversion estimate.
  proute("get", "/api/platform/acquisition/analytics", read, async (client) => {
    await needScope(client, S);
    const q = async (sql) => (await client.query(sql)).rows;
    const total = (await q("SELECT count(*)::int n,count(*) FILTER (WHERE erased_at IS NOT NULL)::int erased FROM waitlist_entries"))[0];
    return {
      totals: { entries: total.n - total.erased, erased: total.erased },
      by_kind: await q("SELECT kind,count(*)::int n FROM waitlist_entries WHERE erased_at IS NULL GROUP BY 1 ORDER BY 1"),
      by_status: await q("SELECT status,count(*)::int n FROM waitlist_entries WHERE erased_at IS NULL GROUP BY 1 ORDER BY 1"),
      by_source: await q("SELECT COALESCE(source->>'utm_source','(none)') AS utm_source,COALESCE(source->>'utm_campaign','(none)') AS utm_campaign,count(*)::int n FROM waitlist_entries WHERE erased_at IS NULL GROUP BY 1,2 ORDER BY n DESC,1,2 LIMIT 50"),
      by_day: await q("SELECT (created_at AT TIME ZONE 'UTC')::date::text AS day,count(*)::int n FROM waitlist_entries WHERE erased_at IS NULL GROUP BY 1 ORDER BY 1 DESC LIMIT 60"),
      by_trade: await q("SELECT COALESCE(lower(trim(trade)),'(none)') AS trade,count(*)::int n FROM waitlist_entries WHERE erased_at IS NULL GROUP BY 1 ORDER BY n DESC,1 LIMIT 50"),
      by_province: await q("SELECT COALESCE(trim(province),'(none)') AS province,count(*)::int n FROM waitlist_entries WHERE erased_at IS NULL GROUP BY 1 ORDER BY n DESC,1 LIMIT 80"),
      by_kind_trade: await q("SELECT kind,COALESCE(lower(trim(trade)),'(none)') AS trade,count(*)::int n FROM waitlist_entries WHERE erased_at IS NULL GROUP BY 1,2 ORDER BY n DESC,1,2 LIMIT 100"),
      referrals: (await q("SELECT count(*)::int n FROM waitlist_entries WHERE referred_by IS NOT NULL AND erased_at IS NULL"))[0].n,
      marketing_opt_in: (await q("SELECT count(*)::int n FROM waitlist_entries e WHERE erased_at IS NULL AND (SELECT status FROM waitlist_consents k WHERE k.entry_id=e.id AND k.purpose='WAITLIST_MARKETING' ORDER BY seq DESC LIMIT 1)='GRANTED'"))[0].n,
      definitions: "Counts of stored, non-erased entries (UTC days). Referrals count entries that arrived with another entry's code. Marketing opt-in is the current state of the separate optional consent. No conversion or forecast is computed.",
    };
  });
}
module.exports = { installPublicWaitlist, installPlatformAcquisition, normalizeContact, clientKey, APPLICANT_KINDS };
