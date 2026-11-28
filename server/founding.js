"use strict";
// M06 Phase B: Founding Member Program. Capacity, eligibility and benefits are configuration (nothing is hard-coded or invented); counts are real rows. Applications come from the provider's own
// context (independent technician or business owner/admin); platform administrators need the FOUNDING_ADMIN scope. Benefits are a pinned FOUNDING_BENEFIT policy version: a member keeps the
// version that applied on approval and moves to newer terms only by explicit consent (grandfathering). No benefit is paid out and no permanent free plan is promised by this code.
const { fail, text, uuid } = require("./lib");
const { signedContext } = require("./security-context");
const { rateLimit } = require("./auth");
const { validateBody } = require("./monetization");

const optText = (v, n) => (v === undefined || v === null || v === "" ? "" : text(v, n));
const needScope = async (client, scope) => { if (!(await client.query("SELECT public.has_platform_scope($1) AS ok", [scope])).rows[0].ok) fail(403, "SCOPE_REQUIRED"); };
// The owner switch is not readable from a network session; the narrow definer reports whether an OPEN program is publicly open (switch on AND program open).
const flagOpen = async (c) => (await c.query("SELECT 1 FROM public.founding_public_stats()")).rowCount > 0;
function eligibility(program, provider) {
  const e = program.eligibility || {};
  const reasons = [];
  if (Array.isArray(e.provider_kinds) && e.provider_kinds.length && !e.provider_kinds.includes(provider.kind)) reasons.push("PROVIDER_KIND_NOT_ELIGIBLE");
  if (e.require_participation_active === true && provider.participation !== "ACTIVE") reasons.push("PARTICIPATION_NOT_ACTIVE");
  if (e.require_verified === true && provider.verification !== "VERIFIED") reasons.push("NOT_VERIFIED");
  return reasons;
}
const cleanEligibility = (b) => {
  const out = {};
  if (b === undefined || b === null) return out;
  if (typeof b !== "object") fail(400, "INVALID_ELIGIBILITY");
  if (b.provider_kinds !== undefined) { if (!Array.isArray(b.provider_kinds) || b.provider_kinds.some((k) => !["BUSINESS", "INDEPENDENT"].includes(k))) fail(400, "INVALID_ELIGIBILITY"); out.provider_kinds = [...new Set(b.provider_kinds)]; }
  for (const k of ["require_participation_active", "require_verified"]) if (b[k] !== undefined) { if (typeof b[k] !== "boolean") fail(400, "INVALID_ELIGIBILITY"); out[k] = b[k]; }
  return out;
};

function installPublicFounding(app, db) {
  // Anonymous, real counts only, and only while the program is open AND the owner switch is on.
  app.get("/api/public/founding", async (req, res, next) => {
    try {
      const out = await db.tx(null, async (c) => {
        await signedContext(c, {}, { kind: "system", scope: "waitlist" });
        const s = (await c.query("SELECT * FROM public.founding_public_stats()")).rows[0];
        return s ? { open: true, name: s.name, capacity: s.capacity, members: s.members } : { open: false };
      });
      res.json(out);
    } catch (e) { next(e); }
  });
}

function installFounding(route) {
  const dual = (m, p, h) => route(m, p, ["owner", "admin"], h, { network: true });
  const myProvider = async (db) => (await db.query("SELECT id,kind,participation,verification,display_name FROM provider_profiles ORDER BY created_at LIMIT 1")).rows[0];
  const view = async (db) => {
    const provider = await myProvider(db);
    const program = (await db.query("SELECT id,name,capacity,eligibility,benefit_policy_key FROM founding_programs WHERE status='OPEN' ORDER BY opened_at DESC NULLS LAST LIMIT 1")).rows[0] || null;
    const open = !!program && (await flagOpen(db));
    const application = provider ? (await db.query("SELECT id,program_id,status,statement,submitted_at,decided_at,decision_note FROM founding_applications WHERE provider_id=$1 ORDER BY submitted_at DESC LIMIT 1", [provider.id])).rows[0] || null : null;
    const member = provider ? (await db.query("SELECT id,program_id,member_no,status,benefit_policy_version_id,joined_at FROM founding_members WHERE provider_id=$1 ORDER BY joined_at DESC LIMIT 1", [provider.id])).rows[0] || null : null;
    const history = member ? (await db.query("SELECT at,action,policy_version_id,consent_text FROM founding_entitlement_history WHERE member_id=$1 ORDER BY seq", [member.id])).rows : [];
    return { provider, open, program: open ? { id: program.id, name: program.name } : null, eligibility_now: open && provider ? eligibility(program, provider) : null, application, member, history };
  };
  dual("get", "/api/network/founding", async (db) => view(db));
  dual("post", "/api/network/founding/apply", async (db, req, ctx) => {
    const provider = await myProvider(db);
    if (!provider) fail(404, "PROVIDER_PROFILE_REQUIRED");
    if (!(await flagOpen(db))) fail(409, "FOUNDING_NOT_OPEN");
    const program = (await db.query("SELECT * FROM founding_programs WHERE status='OPEN' ORDER BY opened_at DESC NULLS LAST LIMIT 1")).rows[0];
    if (!program) fail(409, "FOUNDING_NOT_OPEN");
    await rateLimit(db.pool || { query: (...a) => db.query(...a) }, `founding:${ctx.user_id}`, 10, 3600, "TOO_MANY_REQUESTS");
    const reasons = eligibility(program, provider);
    if (reasons.length) fail(409, reasons[0]);
    const ref = req.body.referral_code ? String(req.body.referral_code) : null;
    if (ref !== null && !/^[A-Z0-9]{8}$/.test(ref)) fail(400, "INVALID_REFERRAL_CODE");
    try {
      const r = (await db.query("INSERT INTO founding_applications(program_id,provider_id,statement,referral_code,submitted_by) VALUES($1,$2,$3,$4,$5) RETURNING id,status", [program.id, provider.id, optText(req.body.statement, 1000), ref, ctx.user_id])).rows[0];
      return r;
    } catch (e) {
      if (e.code === "23505") fail(409, "ALREADY_APPLIED"); // one application per provider per program
      throw e;
    }
  });
  dual("post", "/api/network/founding/withdraw", async (db) => {
    const provider = await myProvider(db);
    const r = provider && (await db.query("UPDATE founding_applications SET status='WITHDRAWN' WHERE provider_id=$1 AND status IN ('SUBMITTED','UNDER_REVIEW') RETURNING id", [provider.id])).rows[0];
    if (!r) fail(404, "NOT_FOUND");
    return { withdrawn: true };
  });
  // Consent to newer benefit terms: the member keeps the pinned version until it explicitly accepts the version now in force.
  dual("post", "/api/network/founding/adopt-benefit", async (db, req, ctx) => {
    const provider = await myProvider(db);
    const m = provider && (await db.query("SELECT m.*,p.benefit_policy_key FROM founding_members m JOIN founding_programs p ON p.id=m.program_id WHERE m.provider_id=$1 AND m.status='ACTIVE'", [provider.id])).rows[0];
    if (!m || !m.benefit_policy_key) fail(404, "NOT_FOUND");
    const cur = (await db.query("SELECT * FROM public.benefit_in_force($1)", [m.benefit_policy_key])).rows[0];
    if (!cur || cur.id === m.benefit_policy_version_id) fail(409, "NO_NEWER_TERMS");
    if (req.body.policy_version_id !== cur.id) fail(409, "TERMS_CHANGED");
    if (req.body.accepted !== true) fail(400, "CONSENT_REQUIRED");
    await db.query("UPDATE founding_members SET benefit_policy_version_id=$2 WHERE id=$1", [m.id, cur.id]);
    await db.query("INSERT INTO founding_entitlement_history(member_id,action,policy_version_id,actor_id,consent_text) VALUES($1,'CONSENTED_TO_NEWER',$2,$3,$4)", [m.id, cur.id, ctx.user_id, text(req.body.consent_text, 2000)]);
    return { adopted_version: cur.version };
  });
}

function installPlatformFounding(proute, audit) {
  const read = ["admin", "support"], write = ["admin"], S = "FOUNDING_ADMIN";
  proute("get", "/api/platform/founding/programs", read, async (client) => {
    await needScope(client, S);
    return (await client.query(`SELECT p.*,(SELECT count(*)::int FROM founding_members m WHERE m.program_id=p.id AND m.status<>'ENDED') AS members FROM founding_programs p ORDER BY created_at DESC`)).rows;
  });
  proute("post", "/api/platform/founding/programs", write, async (client, req, ctx) => {
    await needScope(client, S);
    const cap = req.body.capacity === undefined || req.body.capacity === null ? null : Number(req.body.capacity);
    if (cap !== null && (!Number.isInteger(cap) || cap < 1)) fail(400, "INVALID_CAPACITY");
    const key = req.body.benefit_policy_key ? text(req.body.benefit_policy_key, 60) : null;
    const r = (await client.query("INSERT INTO founding_programs(name,capacity,eligibility,benefit_policy_key,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id,status", [text(req.body.name, 120), cap, cleanEligibility(req.body.eligibility), key, ctx.user_id])).rows[0];
    await audit(client, ctx, "founding.program_created", null, { id: r.id });
    return r;
  });
  proute("patch", "/api/platform/founding/programs/:id", write, async (client, req, ctx) => {
    await needScope(client, S);
    const cur = (await client.query("SELECT * FROM founding_programs WHERE id=$1 FOR UPDATE", [uuid(req.params.id)])).rows[0];
    if (!cur) fail(404, "NOT_FOUND");
    const cap = req.body.capacity === undefined ? cur.capacity : req.body.capacity === null ? null : Number(req.body.capacity);
    if (cap !== null && (!Number.isInteger(cap) || cap < 1)) fail(400, "INVALID_CAPACITY");
    const used = (await client.query("SELECT count(*)::int n FROM founding_members WHERE program_id=$1 AND status<>'ENDED'", [cur.id])).rows[0].n;
    if (cap !== null && cap < used) fail(409, "CAPACITY_BELOW_MEMBERS"); // existing members are never removed by a configuration change
    await client.query("UPDATE founding_programs SET name=$2,capacity=$3,eligibility=$4,benefit_policy_key=$5 WHERE id=$1", [cur.id, req.body.name ? text(req.body.name, 120) : cur.name, cap, req.body.eligibility !== undefined ? cleanEligibility(req.body.eligibility) : cur.eligibility, req.body.benefit_policy_key !== undefined ? (req.body.benefit_policy_key ? text(req.body.benefit_policy_key, 60) : null) : cur.benefit_policy_key]);
    await audit(client, ctx, "founding.program_updated", null, { id: cur.id });
    return { id: cur.id };
  });
  for (const [action, status] of [["open", "OPEN"], ["close", "CLOSED"]]) {
    proute("post", `/api/platform/founding/programs/:id/${action}`, write, async (client, req, ctx) => {
      await needScope(client, S);
      const cur = (await client.query("SELECT * FROM founding_programs WHERE id=$1 FOR UPDATE", [uuid(req.params.id)])).rows[0];
      if (!cur) fail(404, "NOT_FOUND");
      if (status === "OPEN" && cur.capacity === null) fail(409, "CAPACITY_NOT_CONFIGURED"); // an open program needs a configured capacity
      if (status === "OPEN" && cur.status === "CLOSED") fail(409, "PROGRAM_CLOSED");
      await client.query("UPDATE founding_programs SET status=$2,opened_at=CASE WHEN $2='OPEN' THEN now() ELSE opened_at END,closed_at=CASE WHEN $2='CLOSED' THEN now() ELSE closed_at END WHERE id=$1", [cur.id, status]);
      await audit(client, ctx, "founding.program_" + action, null, { id: cur.id });
      return { id: cur.id, status, note: "Public applications also need the owner-only founding_applications_open switch." };
    });
  }
  proute("get", "/api/platform/founding/applications", read, async (client, req) => {
    await needScope(client, S);
    return (await client.query(`SELECT a.id,a.program_id,a.status,a.statement,a.referral_code,a.submitted_at,a.decided_at,a.decision_note,p.display_name,p.kind,p.participation,p.verification,
        (SELECT member_no FROM founding_members m WHERE m.application_id=a.id) AS member_no
      FROM founding_applications a JOIN provider_profiles p ON p.id=a.provider_id WHERE ($1::text IS NULL OR a.status=$1) ORDER BY a.submitted_at DESC LIMIT 300`, [req.query.status ? String(req.query.status) : null])).rows;
  });
  proute("post", "/api/platform/founding/applications/:id/decide", write, async (client, req, ctx) => {
    await needScope(client, S);
    const a = (await client.query("SELECT a.*,p.kind,p.participation,p.verification FROM founding_applications a JOIN provider_profiles p ON p.id=a.provider_id WHERE a.id=$1 FOR UPDATE OF a", [uuid(req.params.id)])).rows[0];
    if (!a) fail(404, "NOT_FOUND");
    const decision = req.body.decision, note = optText(req.body.note, 500);
    if (!["REVIEW", "APPROVE", "REJECT"].includes(decision)) fail(400, "INVALID_DECISION");
    if (!["SUBMITTED", "UNDER_REVIEW"].includes(a.status)) fail(409, "APPLICATION_FINAL");
    if (decision === "REVIEW") { await client.query("UPDATE founding_applications SET status='UNDER_REVIEW' WHERE id=$1", [a.id]); return { id: a.id, status: "UNDER_REVIEW" }; }
    if (decision === "REJECT") {
      if (!note) fail(400, "NOTE_REQUIRED");
      await client.query("UPDATE founding_applications SET status='REJECTED',decided_by=$2,decided_at=now(),decision_note=$3 WHERE id=$1", [a.id, ctx.user_id, note]);
      await audit(client, ctx, "founding.rejected", null, { application: a.id });
      return { id: a.id, status: "REJECTED" };
    }
    const program = (await client.query("SELECT * FROM founding_programs WHERE id=$1", [a.program_id])).rows[0];
    const reasons = eligibility(program, a);
    if (reasons.length) fail(409, reasons[0]);
    const benefit = program.benefit_policy_key ? (await client.query("SELECT id FROM policy_versions WHERE kind='FOUNDING_BENEFIT' AND policy_key=$1 AND status='ACTIVE' AND effective_from<=now() AND (effective_to IS NULL OR now()<effective_to) ORDER BY version DESC LIMIT 1", [program.benefit_policy_key])).rows[0] : null;
    await client.query("UPDATE founding_applications SET status='APPROVED',decided_by=$2,decided_at=now(),decision_note=$3 WHERE id=$1", [a.id, ctx.user_id, note]);
    const m = (await client.query("INSERT INTO founding_members(program_id,provider_id,application_id,benefit_policy_version_id) VALUES($1,$2,$3,$4) RETURNING id,member_no", [a.program_id, a.provider_id, a.id, benefit?.id ?? null])).rows[0]; // capacity is enforced by the trigger
    await client.query("INSERT INTO founding_entitlement_history(member_id,action,policy_version_id,actor_id,detail) VALUES($1,'GRANTED',$2,$3,$4)", [m.id, benefit?.id ?? null, ctx.user_id, { member_no: m.member_no, benefit: benefit ? "pinned" : "none configured" }]);
    await audit(client, ctx, "founding.approved", null, { application: a.id, member_no: m.member_no });
    return { id: a.id, status: "APPROVED", member_id: m.id, member_no: m.member_no, benefit_policy_version_id: benefit?.id ?? null };
  });
  proute("post", "/api/platform/founding/members/:id/status", write, async (client, req, ctx) => {
    await needScope(client, S);
    const status = req.body.status;
    if (!["ACTIVE", "SUSPENDED", "ENDED"].includes(status)) fail(400, "INVALID_STATUS");
    const m = (await client.query("SELECT * FROM founding_members WHERE id=$1 FOR UPDATE", [uuid(req.params.id)])).rows[0];
    if (!m) fail(404, "NOT_FOUND");
    if (m.status === "ENDED") fail(409, "MEMBER_ENDED");
    await client.query("UPDATE founding_members SET status=$2 WHERE id=$1", [m.id, status]);
    await client.query("INSERT INTO founding_entitlement_history(member_id,action,policy_version_id,actor_id,detail) VALUES($1,$2,$3,$4,$5)", [m.id, status === "ACTIVE" ? "REINSTATED" : status === "SUSPENDED" ? "SUSPENDED" : "ENDED", m.benefit_policy_version_id, ctx.user_id, { reason: optText(req.body.reason, 300) }]);
    await audit(client, ctx, "founding.member_" + status.toLowerCase(), null, { member: m.id });
    return { id: m.id, status };
  });
  // Real statistics only (rows that exist). Seats remaining is null while capacity is unconfigured.
  proute("get", "/api/platform/founding/stats", read, async (client) => {
    await needScope(client, S);
    const q = async (sql) => (await client.query(sql)).rows;
    const programs = await q(`SELECT p.id,p.name,p.status,p.capacity,(SELECT count(*)::int FROM founding_members m WHERE m.program_id=p.id AND m.status<>'ENDED') AS members FROM founding_programs p ORDER BY created_at`);
    return {
      programs: programs.map((p) => ({ ...p, seats_remaining: p.capacity === null ? null : p.capacity - p.members })),
      applications_by_status: await q("SELECT status,count(*)::int n FROM founding_applications GROUP BY 1 ORDER BY 1"),
      members_by_status: await q("SELECT status,count(*)::int n FROM founding_members GROUP BY 1 ORDER BY 1"),
      members_by_kind: await q("SELECT p.kind,count(*)::int n FROM founding_members m JOIN provider_profiles p ON p.id=m.provider_id WHERE m.status<>'ENDED' GROUP BY 1 ORDER BY 1"),
      referred_applications: (await q("SELECT count(*)::int n FROM founding_applications WHERE referral_code IS NOT NULL"))[0].n,
      definitions: "Counts of stored rows. Seats remaining = configured capacity minus members that are not ENDED; it is empty while no capacity is configured. No target, forecast or benefit value is computed.",
    };
  });
}
module.exports = { installFounding, installPublicFounding, installPlatformFounding, eligibility };
