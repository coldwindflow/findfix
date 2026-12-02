"use strict";
// M04 Phase I: customer-data-platform FOUNDATION on synthetic data. The platform profile belongs to an authenticated network user and holds identifier HASHES;
// it links to tenant CRM records only through verified evidence (account ownership, a user-issued link code, or a reviewed candidate). Consent, withdrawal,
// suppression, access/export/deletion requests and audit are explicit and append-only. Nothing here sends a message, runs a campaign, or projects tenant data:
// projection grants can be recorded and authorized but cannot run (cdp_projection_active is off and owner-only).
const crypto = require("node:crypto");
const { fail, text, integer, uuid, hash, token, audit } = require("./lib");
const { idempotent } = require("./jobs");
const { signedContext } = require("./security-context");

const CHANNELS = ["EMAIL", "SMS", "LINE", "PUSH", "IN_APP"];
const idHash = (kind, value) => crypto.createHmac("sha256", Buffer.from(process.env.TRACKING_LINK_KEY || process.env.CONTEXT_SIGNING_KEY || "", "hex")).update(`${kind}:${String(value).trim().toLowerCase()}`).digest("hex");
const rateLimitOtp = async (client, id) => {
  const n = (await client.query("SELECT count(*)::int n FROM otp_challenges WHERE identifier_id=$1 AND created_at>now()-interval '1 hour'", [id])).rows[0].n;
  if (n >= 5) fail(429, "OTP_RATE_LIMITED");
};
const trail = (db, actorKind, actorId, profileId, action, detail = {}) => db.query("INSERT INTO cdp_audit(actor_kind,actor_id,profile_id,action,detail) VALUES($1,$2,$3,$4,$5)", [actorKind, actorId, profileId, action, detail]);
async function ensureProfile(db, ctx) {
  let p = (await db.query("SELECT id FROM cdp_profiles WHERE user_id=$1", [ctx.user_id])).rows[0];
  if (!p) {
    p = (await db.query("INSERT INTO cdp_profiles(user_id) VALUES($1) RETURNING id", [ctx.user_id])).rows[0];
    const email = (await db.query("SELECT email FROM users WHERE id=$1", [ctx.user_id])).rows[0].email;
    await db.query("INSERT INTO cdp_identifiers(profile_id,kind,value_hash) VALUES($1,'EMAIL',$2)", [p.id, idHash("EMAIL", email)]);
    await trail(db, "USER", ctx.user_id, p.id, "profile.created");
  }
  const erased = (await db.query("SELECT erased_at FROM cdp_profiles WHERE id=$1", [p.id])).rows[0].erased_at;
  if (erased) fail(410, "PROFILE_ERASED");
  return p.id;
}
const currentConsents = (db, profile) => db.query(`SELECT DISTINCT ON (purpose_code,channel) purpose_code,channel,status,legal_basis,notice_version,source,recorded_at FROM cdp_consents WHERE profile_id=$1 ORDER BY purpose_code,channel,recorded_at DESC,id DESC`, [profile]).then((r) => r.rows);
async function exportOf(db, ctx, profile) {
  const q = async (sql) => (await db.query(sql, [profile])).rows;
  return {
    generated_at: new Date().toISOString(),
    profile: { id: profile, user_id: ctx.user_id },
    identifiers: await q("SELECT kind,verified,verification_method,verified_at,created_at FROM cdp_identifiers WHERE profile_id=$1"),
    note_identifiers: "Identifier values are stored only as keyed hashes; the originals are the ones you gave us.",
    links: await q("SELECT l.tenant_id,l.customer_id,l.basis,l.linked_at,l.unlinked_at,l.unlinked_reason,l.provenance FROM cdp_links l WHERE l.profile_id=$1 ORDER BY l.linked_at"),
    consents: await q("SELECT purpose_code,channel,status,legal_basis,notice_version,source,recorded_at FROM cdp_consents WHERE profile_id=$1 ORDER BY recorded_at"),
    suppressions: await q("SELECT scope,purpose_code,channel,reason,created_at,lifted_at FROM cdp_suppressions WHERE profile_id=$1 ORDER BY created_at"),
    requests: await q("SELECT kind,status,requested_at,handled_at,outcome_note FROM cdp_requests WHERE profile_id=$1 ORDER BY requested_at"),
    audit: await q("SELECT at,actor_kind,action,detail FROM cdp_audit WHERE profile_id=$1 ORDER BY seq"),
  };
}

function installCdp(route, app, db) {
  const runner = require("./network").runner(db);
  const net = (method, url, handler) => app[method](url, (req, res, next) => runner(req, res, next, handler));
  const staff = ["owner", "admin"];
  const syntheticAllowed = async (client) => (await client.query("SELECT public.synthetic_verification_allowed() AS a")).rows[0].a;

  // ---------- the data subject (network user) ----------
  net("get", "/api/network/privacy", async (client, req, ctx) => {
    const profile = await ensureProfile(client, ctx);
    const q = async (sql) => (await client.query(sql, [profile])).rows;
    return {
      profile_id: profile,
      identifiers: await q("SELECT id,kind,verified,verification_method FROM cdp_identifiers WHERE profile_id=$1 ORDER BY created_at"),
      links: await q("SELECT l.id,l.tenant_id,l.customer_id,l.basis,l.linked_at,l.unlinked_at FROM cdp_links l WHERE l.profile_id=$1 ORDER BY l.linked_at"),
      consents: await currentConsents(client, profile),
      suppressions: await q("SELECT id,scope,purpose_code,channel,reason,created_at,lifted_at FROM cdp_suppressions WHERE profile_id=$1 ORDER BY created_at DESC"),
      requests: await q("SELECT id,kind,status,requested_at,handled_at,outcome_note FROM cdp_requests WHERE profile_id=$1 ORDER BY requested_at DESC"),
      purposes: (await client.query("SELECT code,name,category,requires_consent FROM cdp_purposes WHERE active ORDER BY name")).rows,
      tenant_customers: (await client.query("SELECT tenant_id,tenant_name,customer_id FROM public.cdp_my_tenant_customers()")).rows,
    };
  });
  net("get", "/api/network/privacy/export", async (client, req, ctx) => {
    const profile = await ensureProfile(client, ctx);
    await trail(client, "USER", ctx.user_id, profile, "export.self_service");
    return exportOf(client, ctx, profile);
  });
  // A phone number is stored only as a hash and stays UNVERIFIED (never used to merge) until a real verification exists; the fixture exists for synthetic tests only.
  net("post", "/api/network/privacy/identifiers", async (client, req, ctx) => {
    const profile = await ensureProfile(client, ctx);
    const kind = req.body.kind === "EMAIL" ? "EMAIL" : "PHONE";
    const r = await client.query("INSERT INTO cdp_identifiers(profile_id,kind,value_hash) VALUES($1,$2,$3) RETURNING id,kind,verified", [profile, kind, idHash(kind, text(req.body.value, 254))]);
    await trail(client, "USER", ctx.user_id, profile, "identifier.added", { kind });
    return r.rows[0];
  });
  // OTP: a real code is sent through the registered OTP adapter (none is selected today); the code is stored only as a keyed hash and expires.
  net("post", "/api/network/privacy/identifiers/:id/otp", async (client, req, ctx) => {
    const profile = await ensureProfile(client, ctx);
    const ident = (await client.query("SELECT id,kind,value_hash,verified FROM cdp_identifiers WHERE id=$1 AND profile_id=$2", [uuid(req.params.id), profile])).rows[0];
    if (!ident) fail(404, "NOT_FOUND");
    if (ident.verified) fail(409, "ALREADY_VERIFIED");
    const value = text(req.body.value, 254);
    if (idHash(ident.kind, value) !== ident.value_hash) fail(400, "VALUE_MISMATCH");
    const integrations = require("./integrations");
    if (integrations.otp.state().state !== "ready") fail(409, "OTP_PROVIDER_NOT_CONFIGURED");
    await rateLimitOtp(client, ident.id);
    const code = String(require("node:crypto").randomInt(0, 1000000)).padStart(6, "0");
    await client.query("UPDATE otp_challenges SET consumed_at=now() WHERE identifier_id=$1 AND consumed_at IS NULL", [ident.id]);
    await client.query("INSERT INTO otp_challenges(identifier_id,code_hash,expires_at) VALUES($1,$2,now()+interval '10 minutes')", [ident.id, idHash("OTP:" + ident.id, code)]);
    await integrations.otp.send({ to: value, kind: ident.kind, code, purpose: "identity_verification" });
    await trail(client, "USER", ctx.user_id, profile, "otp.sent", { kind: ident.kind });
    return { sent: true, expires_in_minutes: 10 };
  });
  net("post", "/api/network/privacy/identifiers/:id/verify", async (client, req, ctx, res) => {
    const profile = await ensureProfile(client, ctx);
    const live = (await client.query("SELECT c.* FROM otp_challenges c JOIN cdp_identifiers i ON i.id=c.identifier_id WHERE c.identifier_id=$1 AND i.profile_id=$2 AND c.consumed_at IS NULL ORDER BY c.created_at DESC LIMIT 1 FOR UPDATE OF c", [uuid(req.params.id), profile])).rows[0];
    if (live) {
      if (new Date(live.expires_at) < new Date()) fail(410, "OTP_EXPIRED");
      if (live.attempts >= live.max_attempts) fail(429, "OTP_ATTEMPTS_EXCEEDED");
      await client.query("UPDATE otp_challenges SET attempts=attempts+1 WHERE id=$1", [live.id]);
      const ok = idHash("OTP:" + req.params.id, String(req.body.code)) === live.code_hash;
      if (!ok) { res.status(400); return { error: "INVALID_CODE" }; } // returned, not thrown: the attempt counter must be committed
      await client.query("UPDATE otp_challenges SET consumed_at=now() WHERE id=$1", [live.id]);
      try {
        await client.query("UPDATE cdp_identifiers SET verified=true,verification_method='ONE_TIME_CODE',verified_at=now() WHERE id=$1 AND profile_id=$2", [req.params.id, profile]);
      } catch (e) {
        if (e.code === "23505") fail(409, "IDENTIFIER_VERIFIED_ELSEWHERE");
        throw e;
      }
      await trail(client, "USER", ctx.user_id, profile, "identifier.verified", { method: "ONE_TIME_CODE" });
      return { id: req.params.id, verified: true, method: "ONE_TIME_CODE" };
    }
    if (!(await syntheticAllowed(client))) fail(409, "VERIFICATION_UNAVAILABLE");
    if (String(req.body.code) !== "000000") fail(400, "INVALID_CODE");
    let r;
    try {
      r = await client.query("UPDATE cdp_identifiers SET verified=true,verification_method='ONE_TIME_CODE_FIXTURE',verified_at=now() WHERE id=$1 AND profile_id=$2 AND NOT verified RETURNING id,kind", [uuid(req.params.id), profile]);
    } catch (e) {
      if (e.code === "23505") fail(409, "IDENTIFIER_VERIFIED_ELSEWHERE");
      throw e;
    }
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await trail(client, "USER", ctx.user_id, profile, "identifier.verified", { kind: r.rows[0].kind, method: "ONE_TIME_CODE_FIXTURE" });
    return { id: r.rows[0].id, verified: true };
  });
  net("post", "/api/network/privacy/consents", async (client, req, ctx) => {
    const profile = await ensureProfile(client, ctx), b = req.body;
    if (!CHANNELS.includes(b.channel)) fail(400, "INVALID_CHANNEL");
    if (!["GRANTED", "WITHDRAWN"].includes(b.status)) fail(400, "INVALID_STATUS");
    const purpose = (await client.query("SELECT code,requires_consent FROM cdp_purposes WHERE code=$1 AND active", [text(b.purpose_code, 40)])).rows[0];
    if (!purpose) fail(404, "PURPOSE_NOT_FOUND");
    const r = await client.query("INSERT INTO cdp_consents(profile_id,purpose_code,channel,status,legal_basis,notice_version,source,recorded_by_kind,recorded_by) VALUES($1,$2,$3,$4,$5,$6,$7,'USER',$8) RETURNING id,status,recorded_at", [profile, purpose.code, b.channel, b.status, ["CONSENT", "CONTRACT", "LEGITIMATE_INTEREST", "LEGAL_OBLIGATION"].includes(b.legal_basis) ? b.legal_basis : "CONSENT", text(b.notice_version, 40), text(b.source ?? "privacy_page", 80), ctx.user_id]);
    await trail(client, "USER", ctx.user_id, profile, "consent." + b.status.toLowerCase(), { purpose: purpose.code, channel: b.channel, notice_version: b.notice_version });
    return r.rows[0];
  });
  net("post", "/api/network/privacy/suppressions", async (client, req, ctx) => {
    const profile = await ensureProfile(client, ctx), b = req.body;
    if (!["GLOBAL", "PURPOSE", "CHANNEL"].includes(b.scope)) fail(400, "INVALID_SCOPE");
    const r = await client.query("INSERT INTO cdp_suppressions(profile_id,scope,purpose_code,channel,reason,created_by_kind) VALUES($1,$2,$3,$4,$5,'USER') RETURNING id,scope", [profile, b.scope, b.scope === "PURPOSE" ? text(b.purpose_code, 40) : null, b.scope === "CHANNEL" ? (CHANNELS.includes(b.channel) ? b.channel : fail(400, "INVALID_CHANNEL")) : null, text(b.reason ?? "ผู้ใช้ขอปิดรับ", 300)]);
    await trail(client, "USER", ctx.user_id, profile, "suppression.created", { scope: b.scope });
    return r.rows[0];
  });
  net("post", "/api/network/privacy/suppressions/:id/lift", async (client, req, ctx) => {
    const profile = await ensureProfile(client, ctx);
    const r = await client.query("UPDATE cdp_suppressions SET lifted_at=now(),lifted_by=$3 WHERE id=$1 AND profile_id=$2 AND lifted_at IS NULL RETURNING id", [uuid(req.params.id), profile, ctx.user_id]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await trail(client, "USER", ctx.user_id, profile, "suppression.lifted", { id: r.rows[0].id });
    return { lifted: true };
  });
  net("get", "/api/network/privacy/eligibility", async (client, req, ctx) => {
    const profile = await ensureProfile(client, ctx);
    return (await client.query("SELECT public.cdp_eligible($1,$2,$3) AS r", [profile, String(req.query.purpose || ""), String(req.query.channel || "")])).rows[0].r;
  });
  // Linking: (a) the user links a customer record of their own account; (b) the user issues a one-time code for a tenant to present; (c) the user proposes an ambiguous match for review.
  net("post", "/api/network/privacy/links", async (client, req, ctx) => {
    const profile = await ensureProfile(client, ctx);
    const mine = (await client.query("SELECT tenant_id,customer_id FROM public.cdp_my_tenant_customers() WHERE tenant_id=$1 AND customer_id=$2", [uuid(req.body.tenant_id), uuid(req.body.customer_id)])).rows[0];
    if (!mine) fail(404, "NOT_FOUND");
    const r = await client.query("INSERT INTO cdp_links(profile_id,tenant_id,customer_id,basis,provenance,linked_by_kind) VALUES($1,$2,$3,'ACCOUNT_OWNER',$4,'USER') RETURNING id,basis", [profile, mine.tenant_id, mine.customer_id, { evidence: "authenticated account owns the customer record", at: new Date().toISOString() }]);
    await trail(client, "USER", ctx.user_id, profile, "link.created", { basis: "ACCOUNT_OWNER" });
    return r.rows[0];
  });
  net("post", "/api/network/privacy/links/:id/unlink", async (client, req, ctx) => {
    const profile = await ensureProfile(client, ctx);
    const r = await client.query("UPDATE cdp_links SET unlinked_at=now(),unlinked_reason=$3 WHERE id=$1 AND profile_id=$2 AND unlinked_at IS NULL RETURNING id", [uuid(req.params.id), profile, text(req.body.reason, 300)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await trail(client, "USER", ctx.user_id, profile, "link.unlinked", { id: r.rows[0].id });
    return { unlinked: true };
  });
  net("post", "/api/network/privacy/link-codes", async (client, req, ctx) => {
    const profile = await ensureProfile(client, ctx);
    const tenant = uuid(req.body.tenant_id), code = token().slice(0, 16);
    await client.query("INSERT INTO cdp_link_codes(code_hash,profile_id,tenant_id) VALUES($1,$2,$3)", [hash(code), profile, tenant]);
    await trail(client, "USER", ctx.user_id, profile, "link_code.issued", { tenant });
    return { code, expires_in_hours: 24, note: "Give this code only to the business you want to link with." };
  });
  net("post", "/api/network/privacy/match-proposals", async (client, req, ctx) => {
    const profile = await ensureProfile(client, ctx);
    const r = await client.query("INSERT INTO cdp_match_candidates(profile_id,tenant_id,customer_id,evidence,proposed_by) VALUES($1,$2,$3,$4,$5) RETURNING id,status", [profile, uuid(req.body.tenant_id), uuid(req.body.customer_id), { matched_on: Array.isArray(req.body.matched_on) ? req.body.matched_on.slice(0, 5).map(String) : [], note: String(req.body.note || "").slice(0, 300), verified: false }, ctx.user_id]);
    await trail(client, "USER", ctx.user_id, profile, "candidate.proposed", { status: "PENDING_REVIEW" });
    return r.rows[0];
  });
  net("post", "/api/network/privacy/requests", async (client, req, ctx) => {
    const profile = await ensureProfile(client, ctx);
    if (!["ACCESS", "EXPORT", "DELETION", "CORRECTION"].includes(req.body.kind)) fail(400, "INVALID_KIND");
    const r = await client.query("INSERT INTO cdp_requests(profile_id,kind,details) VALUES($1,$2,$3) RETURNING id,kind,status", [profile, req.body.kind, req.body.details ? text(req.body.details, 2000) : null]);
    await trail(client, "USER", ctx.user_id, profile, "request.received", { kind: req.body.kind });
    return r.rows[0];
  });

  // ---------- tenant CRM (tenant staff): link by code, review candidates, import, projection grants, attribution ----------
  route("post", "/api/crm/identity-link", staff, async (client, req, ctx) => {
    const params = [hash(text(req.body.code, 40)), ctx.tenant_id];
    // Match the erasure lock order, then read the current committed code after waiting.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended(profile_id::text,453)) FROM cdp_link_codes WHERE code_hash=$1 AND tenant_id=$2 AND used_at IS NULL", params);
    const code = (await client.query("SELECT code_hash,profile_id FROM cdp_link_codes WHERE code_hash=$1 AND tenant_id=$2 AND used_at IS NULL AND expires_at>now() FOR UPDATE", params)).rows[0];
    if (!code) fail(404, "NOT_FOUND");
    if (!(await client.query("SELECT 1 FROM customers WHERE tenant_id=$1 AND id=$2", [ctx.tenant_id, uuid(req.body.customer_id)])).rowCount) fail(404, "NOT_FOUND");
    const r = await client.query("INSERT INTO cdp_links(profile_id,tenant_id,customer_id,basis,provenance,linked_by_kind) VALUES($1,$2,$3,'USER_LINK_CODE',$4,'TENANT_STAFF') RETURNING id,basis", [code.profile_id, ctx.tenant_id, req.body.customer_id, { evidence: "one-time code issued by the user", staff: ctx.user_id }]);
    await client.query("UPDATE cdp_link_codes SET used_at=now() WHERE code_hash=$1", [code.code_hash]);
    await audit(client, ctx, "crm.identity_linked", r.rows[0].id, { basis: "USER_LINK_CODE" });
    return r.rows[0];
  });
  route("get", "/api/crm/identity-candidates", staff, async (client, req, ctx) => (await client.query("SELECT id,customer_id,evidence,status,proposed_at,decided_at,decision_note FROM cdp_match_candidates WHERE tenant_id=$1 ORDER BY proposed_at DESC LIMIT 100", [ctx.tenant_id])).rows);
  route("post", "/api/crm/identity-candidates/:id/decide", staff, async (client, req, ctx) => {
    if (!["CONFIRMED", "REJECTED"].includes(req.body.decision)) fail(400, "INVALID_DECISION");
    const params = [uuid(req.params.id), ctx.tenant_id];
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended(profile_id::text,453)) FROM cdp_match_candidates WHERE id=$1 AND tenant_id=$2 AND status='PENDING_REVIEW'", params);
    const c = (await client.query("SELECT * FROM cdp_match_candidates WHERE id=$1 AND tenant_id=$2 AND status='PENDING_REVIEW' FOR UPDATE", params)).rows[0];
    if (!c) fail(404, "NOT_FOUND");
    await client.query("UPDATE cdp_match_candidates SET status=$2,decided_by=$3,decided_at=now(),decision_note=$4 WHERE id=$1", [c.id, req.body.decision, ctx.user_id, text(req.body.note, 500)]);
    if (req.body.decision === "CONFIRMED") await client.query("INSERT INTO cdp_links(profile_id,tenant_id,customer_id,basis,provenance,linked_by_kind) VALUES($1,$2,$3,'REVIEWED_CANDIDATE',$4,'TENANT_STAFF')", [c.profile_id, c.tenant_id, c.customer_id, { evidence: "tenant staff reviewed the proposed match", candidate: c.id }]);
    await audit(client, ctx, "crm.identity_candidate_" + req.body.decision.toLowerCase(), c.id);
    return { id: c.id, status: req.body.decision };
  });
  route("get", "/api/crm/identity-links", staff, async (client, req, ctx) => (await client.query("SELECT id,customer_id,basis,linked_at,unlinked_at FROM cdp_links WHERE tenant_id=$1 ORDER BY linked_at DESC LIMIT 200", [ctx.tenant_id])).rows);
  route("post", "/api/crm/import", staff, async (client, req, ctx) => idempotent(client, req, ctx, async () => {
    if (!Array.isArray(req.body.rows) || req.body.rows.length < 1 || req.body.rows.length > 500) fail(400, "INVALID_ROWS");
    const digits = (v) => { let d = String(v || "").replace(/\D/g, ""); if (d.startsWith("66") && d.length >= 11) d = "0" + d.slice(2); return d; };
    const rows = req.body.rows.map((row) => {
      if (!row || typeof row !== "object" || Array.isArray(row)) fail(400, "INVALID_ROW");
      const email = row.email === undefined || row.email === null || row.email === "" ? "" : typeof row.email === "string" ? row.email.trim().toLowerCase() : fail(400, "INVALID_EMAIL");
      const phone = row.phone === undefined || row.phone === null || row.phone === "" ? "" : typeof row.phone === "string" ? row.phone.trim() : fail(400, "INVALID_PHONE");
      if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) fail(400, "INVALID_EMAIL");
      if (phone && !/^[+()\d .-]{5,50}$/.test(phone)) fail(400, "INVALID_PHONE");
      return { name: text(row.name, 200), phone, email, keys: [digits(phone), email].filter(Boolean) };
    });
    // De-duplicate on the server (phone digits or e-mail), inside the file and against customers already on file. Duplicates are reported, never silently created.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["crm-import:" + ctx.tenant_id]);
    const seen = new Set((await client.query("SELECT phone,email FROM customers WHERE tenant_id=$1", [ctx.tenant_id])).rows.flatMap((c) => [digits(c.phone), String(c.email || "").toLowerCase()]).filter(Boolean));
    const fresh = [];
    let skipped = 0;
    for (const r of rows) { if (r.keys.some((k) => seen.has(k))) { skipped++; continue; } r.keys.forEach((k) => seen.add(k)); fresh.push(r); }
    const imp = (await client.query("INSERT INTO crm_imports(tenant_id,imported_by,source_label,row_count) VALUES($1,$2,$3,$4) RETURNING id", [ctx.tenant_id, ctx.user_id, text(req.body.source_label, 120), fresh.length])).rows[0];
    for (const r of fresh) await client.query("INSERT INTO customers(tenant_id,name,phone,email,import_id) VALUES($1,$2,$3,$4,$5)", [ctx.tenant_id, r.name, r.phone, r.email, imp.id]);
    await audit(client, ctx, "crm.imported", imp.id, { rows: fresh.length, skipped_duplicates: skipped });
    return { import_id: imp.id, imported: fresh.length, skipped_duplicates: skipped, platform_marketing_basis: "NONE", note: "Imported customers are tenant records only; they carry no platform marketing permission and create no platform profile." };
  }));
  route("post", "/api/crm/projection-grants", staff, async (client, req, ctx) => {
    const r = await client.query("INSERT INTO cdp_projection_grants(tenant_id,purpose_code,fields,legal_basis_note,proposed_by) VALUES($1,$2,$3,$4,$5) RETURNING id,status", [ctx.tenant_id, text(req.body.purpose_code, 40), Array.isArray(req.body.fields) ? req.body.fields.map(String) : [], text(req.body.legal_basis_note, 1000), ctx.user_id]);
    await audit(client, ctx, "crm.projection_proposed", r.rows[0].id);
    return { ...r.rows[0], active: false, note: "A grant records authorization only. No data is projected while projection is inactive." };
  });
  route("get", "/api/crm/projection-grants", staff, async (client, req, ctx) => (await client.query("SELECT id,purpose_code,fields,status,authorized_at,revoked_at FROM cdp_projection_grants WHERE tenant_id=$1 ORDER BY authorized_at NULLS LAST", [ctx.tenant_id])).rows);
  route("post", "/api/crm/projection-grants/:id/revoke", staff, async (client, req, ctx) => {
    const r = await client.query("UPDATE cdp_projection_grants SET status='REVOKED',revoked_at=now() WHERE tenant_id=$1 AND id=$2 AND status<>'REVOKED' RETURNING id", [ctx.tenant_id, uuid(req.params.id)]);
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await audit(client, ctx, "crm.projection_revoked", r.rows[0].id);
    return { revoked: true };
  });
  route("get", "/api/attribution/summary", ["owner", "admin", "accountant"], async (client, req, ctx) => ({
    definition: "Attribution facts are recorded when a job is created, separately from job source, campaign and referral. A repeat booking with the original business stays attributed to it.",
    rows: (await client.query("SELECT kind,channel,count(*)::int AS jobs,count(*) FILTER (WHERE commission_exempt)::int AS commission_exempt FROM attribution_events WHERE tenant_id=$1 GROUP BY kind,channel ORDER BY kind,channel", [ctx.tenant_id])).rows,
  }));
}

// ---------- platform privacy administration ----------
function installPlatformCdp(proute, audit) {
  const read = ["admin", "support"], write = ["admin"];
  proute("get", "/api/platform/cdp/overview", read, async (client) => ({
    profiles: (await client.query("SELECT count(*)::int n FROM cdp_profiles WHERE erased_at IS NULL")).rows[0].n,
    open_requests: (await client.query("SELECT kind,count(*)::int n FROM cdp_requests WHERE status IN ('RECEIVED','IN_PROGRESS') GROUP BY kind")).rows,
    projection_active: (await client.query("SELECT value FROM platform_settings WHERE key='cdp_projection_active'")).rows[0].value,
    note: "Counts only: the platform holds no tenant customer lists and no raw identifiers.",
  }));
  proute("get", "/api/platform/cdp/purposes", read, async (client) => (await client.query("SELECT code,name,category,requires_consent,active FROM cdp_purposes ORDER BY name")).rows);
  proute("post", "/api/platform/cdp/purposes", write, async (client, req, ctx) => {
    const category = req.body.category;
    if (!["TRANSACTIONAL", "SERVICE_REMINDER", "MARKETING", "ANALYTICS"].includes(category)) fail(400, "INVALID_CATEGORY");
    const r = await client.query("INSERT INTO cdp_purposes(code,name,category,requires_consent) VALUES($1,$2,$3,$4) RETURNING code,name,category,requires_consent", [text(req.body.code, 40), text(req.body.name, 120), category, req.body.requires_consent === true || ["MARKETING", "ANALYTICS"].includes(category)]);
    await audit(client, ctx, "cdp.purpose_created", null, { code: r.rows[0].code });
    return r.rows[0];
  });
  proute("get", "/api/platform/cdp/requests", read, async (client, req) => (await client.query("SELECT id,profile_id,kind,details,status,requested_at,handled_at,outcome_note FROM cdp_requests WHERE ($1::text IS NULL OR status=$1) ORDER BY requested_at LIMIT 200", [req.query.status ? String(req.query.status) : null])).rows);
  proute("post", "/api/platform/cdp/requests/:id/handle", write, async (client, req, ctx) => {
    const r = (await client.query("SELECT * FROM cdp_requests WHERE id=$1 FOR UPDATE", [uuid(req.params.id)])).rows[0];
    if (!r) fail(404, "NOT_FOUND");
    const action = req.body.action, note = req.body.note ? text(req.body.note, 1000) : null;
    if (!["start", "complete", "reject"].includes(action)) fail(400, "INVALID_ACTION");
    if (["COMPLETED", "REJECTED"].includes(r.status)) fail(409, "CDP_REQUEST_FINAL");
    let outcome = note;
    if (action === "complete" && r.kind === "DELETION") {
      // Platform-held data only: identifiers are deleted, links are closed, the profile is marked erased. Tenant CRM records are controlled by the tenants and are not touched.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,453))", [r.profile_id]);
      await client.query("UPDATE cdp_match_candidates SET status='REJECTED',decided_at=now(),decided_by=$2,decision_note='Profile erased' WHERE profile_id=$1 AND status='PENDING_REVIEW'", [r.profile_id, ctx.user_id]);
      await client.query("DELETE FROM cdp_identifiers WHERE profile_id=$1", [r.profile_id]);
      await client.query("UPDATE cdp_links SET unlinked_at=now(),unlinked_reason='erasure request' WHERE profile_id=$1 AND unlinked_at IS NULL", [r.profile_id]);
      await client.query("DELETE FROM cdp_link_codes WHERE profile_id=$1", [r.profile_id]);
      await client.query("UPDATE cdp_profiles SET erased_at=now() WHERE id=$1", [r.profile_id]);
      outcome = (note ? note + " | " : "") + "platform identifiers erased; consent and audit history retained as records of processing; tenant CRM records are not affected";
    }
    await client.query("UPDATE cdp_requests SET status=$2,handled_by=$3,handled_at=CASE WHEN $2 IN ('COMPLETED','REJECTED') THEN now() END,outcome_note=$4 WHERE id=$1", [r.id, action === "start" ? "IN_PROGRESS" : action === "complete" ? "COMPLETED" : "REJECTED", ctx.user_id, outcome]);
    await client.query("INSERT INTO cdp_audit(actor_kind,actor_id,profile_id,action,detail) VALUES('PLATFORM',$1,$2,$3,$4)", [ctx.user_id, r.profile_id, "request." + action, { kind: r.kind }]);
    return { id: r.id, status: action === "start" ? "IN_PROGRESS" : action === "complete" ? "COMPLETED" : "REJECTED", note: outcome };
  });
  proute("get", "/api/platform/cdp/projection-grants", read, async (client) => (await client.query("SELECT tenant_id,id,purpose_code,fields,status,authorized_at FROM cdp_projection_grants ORDER BY authorized_at NULLS FIRST LIMIT 200")).rows);
  proute("post", "/api/platform/cdp/projection-grants/:id/decide", write, async (client, req, ctx) => {
    const d = req.body.decision;
    if (!["AUTHORIZED", "REVOKED"].includes(d)) fail(400, "INVALID_DECISION");
    const r = await client.query("UPDATE cdp_projection_grants SET status=$2,authorized_by=CASE WHEN $2='AUTHORIZED' THEN $3::uuid END,authorized_at=CASE WHEN $2='AUTHORIZED' THEN now() END,revoked_at=CASE WHEN $2='REVOKED' THEN now() END WHERE id=$1 AND status='PROPOSED' RETURNING id,tenant_id", [uuid(req.params.id), d, ctx.user_id]);
    if (!r.rowCount) fail(409, "CDP_GRANT_STATE_INVALID");
    await audit(client, ctx, "cdp.projection_" + d.toLowerCase(), r.rows[0].tenant_id, { grant: r.rows[0].id });
    return { id: r.rows[0].id, status: d, active: false };
  });
  // Even with authorized grants nothing is projected: the capability is off until the owner enables it and legal review is done.
  proute("post", "/api/platform/cdp/projection/run", write, async (client) => {
    const on = (await client.query("SELECT value FROM platform_settings WHERE key='cdp_projection_active'")).rows[0].value === true;
    if (!on) fail(409, "PROJECTION_INACTIVE");
    fail(501, "PROJECTION_NOT_IMPLEMENTED");
  });
}
module.exports = { installCdp, installPlatformCdp, idHash };
