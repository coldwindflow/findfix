"use strict";
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const scrypt = promisify(crypto.scrypt);
const { fail, text, email, hash, token, uuid, audit } = require("./lib");
const { signedContext } = require("./security-context");
async function passwordHash(password) {
  if (
    typeof password !== "string" ||
    password.length < 12 ||
    password.length > 128
  )
    fail(400, "PASSWORD_12_TO_128");
  const salt = token();
  const derived = await scrypt(password, salt, 64);
  return `${salt}:${derived.toString("hex")}`;
}
async function passwordMatches(password, stored) {
  if (typeof password !== "string" || password.length > 128) return false;
  const [salt, hex] = (stored || "dummy:").split(":");
  const derived = await scrypt(password, salt, 64);
  const expected = Buffer.from(hex, "hex");
  return (
    expected.length === derived.length &&
    crypto.timingSafeEqual(expected, derived)
  );
}
function sessionToken(req) {
  return (
    (req.headers.cookie || "")
      .split(";")
      .map((v) => v.trim())
      .find((v) => v.startsWith("ff_session="))
      ?.slice(11) || ""
  );
}
const { secureAttr } = require("./cookie-flags");
function cookie(res, value, age = 43200) {
  res.setHeader(
    "Set-Cookie",
    require("./config").sessionCookie("ff_session", value, "/", age),
  );
}
// SYS-01 FF-002: business code from the Latin LETTERS of the name (if any) plus a random suffix. Digits are dropped, so a phone number
// typed into the name can never become the public code; no sequential id either.
function autoSlug(name) {
  const ascii = String(name || "").normalize("NFKD").toLowerCase().replace(/[^a-z]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30).replace(/-+$/, "");
  const base = ascii.length >= 3 ? ascii : "shop";
  return `${base}-${crypto.randomBytes(5).toString("hex").slice(0, 7)}`;
}
// A new business (tenant) owned by `user` on the platform's Free plan, and a session in it. Shared by registration (new account) and
// SYS-01 R3 "เพิ่มกิจการใหม่" (existing account, password re-verified): same constraint-checked code, Free-plan guard and audit.
async function createBusiness(client, res, user, tenantName, wanted = null, detail = undefined) {
  // Unique by the database constraint; a generated code that collides (concurrent registration) is retried with a new random suffix.
  let t;
  for (let attempt = 0; ; attempt++) {
    await client.query("SAVEPOINT tenant_slug");
    try {
      t = (await client.query("INSERT INTO tenants(name,slug) VALUES($1,$2) RETURNING id,slug", [tenantName, wanted || autoSlug(tenantName)])).rows[0];
      await client.query("RELEASE SAVEPOINT tenant_slug");
      break;
    } catch (e) {
      await client.query("ROLLBACK TO SAVEPOINT tenant_slug");
      if (wanted || e.code !== "23505" || attempt >= 7) throw e;
    }
  }
  await signedContext(client, { tenant_id: t.id, user_id: user.id, grant_role: "owner" }, { kind: "auth", scope: "member-write" });
  await client.query("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'owner')", [t.id, user.id]);
  // Fair Share Economy: a new business starts on the platform's configured Free plan (no card, no trial, no expiry). Only a governed
  // zero-price plan can be granted this way (database guard); nothing in the request body can choose or upgrade the plan.
  await client.query("SELECT public.start_free_plan($1)", [t.id]);
  const session = await newSession(client, res, user, t.id);
  await audit(client, { tenant_id: t.id, user_id: user.id }, "tenant.created", t.id, detail);
  return session;
}
async function newSession(db, res, user, tenantId) {
  const secret = token(),
    csrf = token();
  await signedContext(
    db,
    { tenant_id: tenantId, user_id: user.id },
    { kind: "auth", scope: "session-write" },
  );
  await db.query(
    "INSERT INTO sessions(token_hash,user_id,tenant_id,csrf_token) VALUES($1,$2,$3,$4)",
    [hash(secret), user.id, tenantId, csrf],
  );
  // Cookie applied only after transaction commits by the public route wrapper.
  res.locals.sessionSecret = secret;
  await signedContext(db, {
    tenant_id: tenantId,
    user_id: user.id,
    session_hash: hash(secret),
  });
  return { user_id: user.id, tenant_id: tenantId, csrf_token: csrf };
}
// Fixed-window counter keyed by a hash; also used for resource-heavy scheduling endpoints.
async function rateLimit(db, key, max = 30, windowSeconds = 900, code = "TOO_MANY_ATTEMPTS") {
  const r = await db.query(
    `INSERT INTO auth_limits(key_hash,expires_at) VALUES($1,now()+$2*interval '1 second')
    ON CONFLICT(key_hash) DO UPDATE SET attempts=CASE WHEN auth_limits.expires_at<now() THEN 1 ELSE auth_limits.attempts+1 END,
    expires_at=CASE WHEN auth_limits.expires_at<now() THEN now()+$2*interval '1 second' ELSE auth_limits.expires_at END RETURNING attempts,GREATEST(1,ceil(extract(epoch FROM expires_at-now())))::int AS retry_after`,
    [hash(key), windowSeconds],
  );
  if (Math.random() < 0.01) await db.query("DELETE FROM auth_limits WHERE expires_at<now()-interval '1 hour'");
  if (r.rows[0].attempts > max) {
    try { fail(429, code); } catch (e) { e.retryAfter = r.rows[0].retry_after; throw e; }
  }
}
async function context(client, req) {
  await signedContext(
    client,
    { session_hash: hash(sessionToken(req)) },
    { kind: "auth", scope: "session-read" },
  );
  const sessionHash = hash(sessionToken(req));
  const readIdentity = () =>
    client.query(
      `SELECT s.user_id,s.tenant_id,s.csrf_token,m.role,t.status,t.name AS tenant_name,t.slug,t.timezone,t.buffer_min,t.step_min,t.scheduled_enabled,t.urgent_enabled,t.zone_filter,t.published_days_only,u.name
    FROM sessions s JOIN memberships m ON m.tenant_id=s.tenant_id AND m.user_id=s.user_id
    JOIN tenants t ON t.id=m.tenant_id JOIN users u ON u.id=m.user_id
    WHERE s.token_hash=$1 AND s.expires_at>now() AND m.active=true AND t.status<>'closed'`,
      [sessionHash],
    );
  const r = await readIdentity();
  if (!r.rowCount) fail(401, "AUTH_REQUIRED");
  await signedContext(client, {
    ...r.rows[0],
    session_hash: sessionHash,
  });
  if (!(await client.query("SELECT public.lock_actor() AS ok")).rows[0].ok)
    fail(401, "AUTH_REQUIRED");
  // A settings or membership update can commit while the identity locks are acquired.
  const ctx = (await readIdentity()).rows[0];
  if (!ctx) fail(401, "AUTH_REQUIRED");
  if (!["GET", "HEAD"].includes(req.method)) {
    if (req.headers["x-csrf-token"] !== ctx.csrf_token)
      fail(403, "CSRF_REJECTED");
    if (!["trial", "active"].includes(ctx.status) && !["/api/logout", "/api/session/switch"].includes(req.path))
      fail(403, "TENANT_READ_ONLY");
  }
  return ctx;
}
function roles(ctx, permitted) {
  if (!permitted.includes(ctx.role)) fail(403, "ROLE_FORBIDDEN");
}
function installAuth(app, db, route, origin) {
  function publicPost(path, fn) {
    app.post(path, async (req, res, next) => {
      try {
        await rateLimit(db.pool, `${req.ip}:${path}`);
        const result = await db.tx(null, async (client) => {
          const scope =
            path === "/api/register"
              ? "register"
              : path === "/api/login"
                ? "login-read"
                : "invite-read";
          await signedContext(
            client,
            {
              subject_email:
                typeof req.body.email === "string"
                  ? req.body.email.trim().toLowerCase()
                  : null,
              invite_hash:
                typeof req.body.token === "string"
                  ? hash(req.body.token)
                  : null,
            },
            { kind: "auth", scope },
          );
          return fn(client, req, res);
        });
        if (res.locals.sessionSecret) cookie(res, res.locals.sessionSecret);
        res.status(res.locals.status || 201).json(result);
      } catch (e) {
        next(e);
      }
    });
  }
  publicPost("/api/register", async (client, req, res) => {
    const b = req.body;
    const mail = email(b.email),
      name = text(b.name),
      tenantName = text(b.tenant_name),
      // SYS-01 FF-002: the business code is generated by the server unless a caller supplies one (existing clients keep working).
      wanted = typeof b.slug === "string" && b.slug.trim() ? text(b.slug, 50) : null;
    if (wanted && !/^[a-z0-9][a-z0-9-]{2,49}$/.test(wanted)) fail(400, "INVALID_SLUG");
    const pwd = await passwordHash(b.password);
    const u = (
      await client.query(
        "INSERT INTO users(email,password_hash,name) VALUES($1,$2,$3) RETURNING id",
        [mail, pwd, name],
      )
    ).rows[0];
    return createBusiness(client, res, u, tenantName, wanted);
  });
  // Sign in with e-mail + password. The business code is optional: it is only needed to choose between businesses when the same
  // person belongs to several. Tenant identity always comes from an active membership, never from the request alone, and the
  // list of businesses is revealed only after the password has been verified.
  publicPost("/api/login", async (client, req, res) => {
    const slug = typeof req.body.slug === "string" && req.body.slug.trim() ? text(req.body.slug, 50) : null;
    const r = await client.query(
      `SELECT u.id,u.password_hash,m.tenant_id,m.role,t.slug,t.name,EXISTS(SELECT 1 FROM public.storefront_logo(t.slug)) AS has_logo FROM users u JOIN memberships m ON m.user_id=u.id
      JOIN tenants t ON t.id=m.tenant_id WHERE u.email=$1 AND ($2::text IS NULL OR t.slug=$2) AND m.active AND t.status<>'closed'
      ORDER BY t.name,t.slug`,
      [email(req.body.email), slug],
    );
    const match = await passwordMatches(
      req.body.password,
      r.rows[0]?.password_hash,
    );
    if (!match || !r.rowCount) fail(401, "INVALID_CREDENTIALS");
    if (r.rowCount > 1) {
      res.locals.status = 200;
      return { tenant_selection_required: true, tenants: r.rows.map((t) => ({ slug: t.slug, name: t.name, role: t.role, has_logo: t.has_logo })) };
    }
    return newSession(client, res, r.rows[0], r.rows[0].tenant_id);
  });
  publicPost("/api/invitations/accept", async (client, req, res) => {
    if (
      !(await client.query("SELECT public.lock_invitation() AS ok")).rows[0].ok
    )
      fail(410, "INVITATION_EXPIRED");
    const r = await client.query(
      `SELECT i.* FROM invitations i JOIN tenants t ON t.id=i.tenant_id
      WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now() AND t.status IN ('trial','active')`,
      [hash(text(req.body.token, 100))],
    );
    if (!r.rowCount) fail(410, "INVITATION_EXPIRED");
    const invite = r.rows[0];
    await signedContext(
      client,
      { subject_email: invite.email, invite_hash: hash(req.body.token) },
      { kind: "auth", scope: "invite-user-read" },
    );
    let user = (
      await client.query("SELECT id,password_hash FROM users WHERE email=$1", [
        invite.email,
      ])
    ).rows[0];
    if (user) {
      if (!(await passwordMatches(req.body.password, user.password_hash)))
        fail(401, "INVALID_CREDENTIALS");
    } else
      user = (
        await client.query(
          "INSERT INTO users(email,name,password_hash) VALUES($1,$2,$3) RETURNING id",
          [
            invite.email,
            text(req.body.name),
            await passwordHash(req.body.password),
          ],
        )
      ).rows[0];
    // Existing membership cannot be elevated or reactivated by an invitation.
    await signedContext(
      client,
      {
        tenant_id: invite.tenant_id,
        user_id: user.id,
        grant_role: invite.role,
        invite_hash: hash(req.body.token),
      },
      { kind: "auth", scope: "member-write" },
    );
    await client.query(
      "INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,$3)",
      [invite.tenant_id, user.id, invite.role],
    );
    await client.query(
      "UPDATE invitations SET used_at=now() WHERE tenant_id=$1 AND id=$2",
      [invite.tenant_id, invite.id],
    );
    const session = await newSession(client, res, user, invite.tenant_id);
    await audit(
      client,
      { tenant_id: invite.tenant_id, user_id: user.id },
      "membership.accepted",
      user.id,
      { role: invite.role },
    );
    return session;
  });
  route("get", "/api/session", null, async (client, req, ctx) => ctx);
  route("post", "/api/logout", null, async (client, req, ctx, res) => {
    await client.query(
      "DELETE FROM sessions WHERE token_hash=$1 AND user_id=$2",
      [hash(sessionToken(req)), ctx.user_id],
    );
    res.locals.clearCookie = true;
    return { ok: true };
  });
  // SYS-01 R3 (FF-008): profile menu = account and business centre. All three reuse the existing auth scopes: the account's own
  // memberships are read under "login-read" bound to THIS session's e-mail (never a request value), so nobody can list or enter a
  // business they are not an active member of. Switching and adding a business re-verify the password, end this session and start a
  // new one in the target tenant (same newSession as sign-in); a replay or a concurrent duplicate finds the old session gone (401).
  const MY_BUSINESSES = `SELECT u.id,u.password_hash,m.tenant_id,m.role,t.slug,t.name,EXISTS(SELECT 1 FROM public.storefront_logo(t.slug)) AS has_logo FROM users u
    JOIN memberships m ON m.user_id=u.id JOIN tenants t ON t.id=m.tenant_id WHERE u.email=$1 AND ($2::text IS NULL OR t.slug=$2) AND m.active AND t.status<>'closed'
    ORDER BY t.name,t.slug`;
  const ownEmail = async (client, ctx) => {
    const r = await client.query("SELECT email FROM users WHERE id=$1", [ctx.user_id]);
    if (!r.rowCount) fail(401, "AUTH_REQUIRED");
    return r.rows[0].email;
  };
  const endThisSession = async (client, req, ctx) => {
    const r = await client.query("DELETE FROM sessions WHERE token_hash=$1 AND user_id=$2", [hash(sessionToken(req)), ctx.user_id]);
    if (r.rowCount !== 1) fail(401, "AUTH_REQUIRED");
  };
  const STAFF = ["owner", "admin", "dispatcher", "accountant", "technician"];
  route("get", "/api/session/businesses", null, async (client, req, ctx) => {
    const plan = ["owner", "admin", "dispatcher", "accountant"].includes(ctx.role)
      ? (await client.query("SELECT p.code,p.name FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.tenant_id=$1", [ctx.tenant_id])).rows[0] || null
      : null;
    const mail = await ownEmail(client, ctx);
    await signedContext(client, { subject_email: mail }, { kind: "auth", scope: "login-read" });
    const rows = (await client.query(MY_BUSINESSES, [mail, null])).rows;
    return {
      plan,
      can_add_business: STAFF.includes(ctx.role),
      businesses: rows.map((t) => ({ slug: t.slug, name: t.name, role: t.role, has_logo: t.has_logo, current: t.tenant_id === ctx.tenant_id })),
    };
  });
  route("post", "/api/session/switch", null, async (client, req, ctx, res) => {
    const slug = text(req.body.slug, 50);
    await rateLimit(db.pool, `switch:${ctx.user_id}`, 20, 900);
    const mail = await ownEmail(client, ctx);
    await endThisSession(client, req, ctx);
    await signedContext(client, { subject_email: mail }, { kind: "auth", scope: "login-read" });
    const r = await client.query(MY_BUSINESSES, [mail, slug]);
    if (!(await passwordMatches(req.body.password, r.rows[0]?.password_hash)) || !r.rowCount) fail(401, "INVALID_CREDENTIALS");
    const session = await newSession(client, res, r.rows[0], r.rows[0].tenant_id);
    await audit(client, { tenant_id: r.rows[0].tenant_id, user_id: r.rows[0].id }, "session.switched", r.rows[0].id);
    return session;
  });
  route("post", "/api/session/businesses", null, async (client, req, ctx, res) => {
    if (!STAFF.includes(ctx.role)) fail(403, "ROLE_FORBIDDEN");
    const tenantName = text(req.body.tenant_name);
    await rateLimit(db.pool, `add-business:${ctx.user_id}`, 5, 3600, "TOO_MANY_REQUESTS");
    const mail = await ownEmail(client, ctx);
    await endThisSession(client, req, ctx);
    await signedContext(client, { subject_email: mail }, { kind: "auth", scope: "register" });
    const u = (await client.query("SELECT id,password_hash FROM users WHERE email=$1", [mail])).rows[0];
    if (!(await passwordMatches(req.body.password, u?.password_hash)) || !u) fail(401, "INVALID_CREDENTIALS");
    return createBusiness(client, res, u, tenantName, null, { via: "existing_account" });
  });
  route(
    "get",
    "/api/members",
    ["owner", "admin", "dispatcher"],
    async (client, req, ctx) =>
      (
        await client.query(
          `SELECT m.user_id,m.role,m.active,u.name,u.email FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=$1 ORDER BY u.name`,
          [ctx.tenant_id],
        )
      ).rows,
  );
  route(
    "post",
    "/api/invitations",
    ["owner", "admin"],
    async (client, req, ctx) => {
      const role = req.body.role;
      if (
        ![
          "admin",
          "dispatcher",
          "technician",
          "accountant",
          "customer",
        ].includes(role) ||
        (ctx.role === "admin" && role === "admin")
      )
        fail(403, "ROLE_FORBIDDEN");
      const secret = token();
      const r = await client.query(
        "INSERT INTO invitations(tenant_id,email,role,token_hash) VALUES($1,$2,$3,$4) RETURNING id",
        [ctx.tenant_id, email(req.body.email), role, hash(secret)],
      );
      await audit(client, ctx, "invitation.created", r.rows[0].id, { role });
      return {
        id: r.rows[0].id,
        invitation_url: `${origin}/#invite=${secret}`,
      };
    },
  );
  route("patch", "/api/members/:id", ["owner"], async (client, req, ctx) => {
    const id = uuid(req.params.id);
    if (id === ctx.user_id || typeof req.body.active !== "boolean")
      fail(400, "INVALID_MEMBERSHIP_CHANGE");
    let released = { offers: 0, fallback_jobs: [] };
    if (!req.body.active) {
      // Serialize with booking/assignment so no job can be assigned between the check and the change.
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1),77101)", [ctx.tenant_id]);
      const assigned = await client.query(
        `SELECT DISTINCT j.id FROM jobs j LEFT JOIN allocations a ON a.tenant_id=j.tenant_id AND a.job_id=j.id
          WHERE j.tenant_id=$1 AND ((j.technician_id=$2 AND j.state IN ('CONFIRMED','EN_ROUTE','IN_PROGRESS','PAUSED','COMPLETION_SUBMITTED'))
             OR (a.technician_id=$2 AND a.active AND a.busy_end_at>now() AND j.state NOT IN ('CANCELLED','ACCEPTED')))`,
        [ctx.tenant_id, id],
      );
      if (assigned.rowCount) fail(409, "TECHNICIAN_HAS_ACTIVE_JOBS");
      const offers = await client.query(
        "UPDATE offers SET status='cancelled' WHERE tenant_id=$1 AND technician_id=$2 AND status='pending' RETURNING job_id",
        [ctx.tenant_id, id],
      );
      released.offers = offers.rowCount;
      await client.query(
        "UPDATE reschedule_proposals SET status='SUPERSEDED' WHERE tenant_id=$1 AND proposed_by_tech=$2 AND status='PROPOSED'",
        [ctx.tenant_id, id],
      );
      const fallback = await client.query(
        `UPDATE jobs SET state='ADMIN_FALLBACK',version=version+1,updated_at=now() WHERE tenant_id=$1 AND state='SEARCHING' AND id=ANY($2::uuid[])
          AND NOT EXISTS(SELECT 1 FROM offers o WHERE o.tenant_id=$1 AND o.job_id=jobs.id AND o.status='pending' AND o.expires_at>now()) RETURNING id`,
        [ctx.tenant_id, [...new Set(offers.rows.map((o) => o.job_id))]],
      );
      released.fallback_jobs = fallback.rows.map((j) => j.id);
      for (const job of released.fallback_jobs)
        await audit(client, ctx, "dispatch.fallback", job, { reason: "technician_deactivated" });
    }
    const r = await client.query(
      "UPDATE memberships SET active=$3 WHERE tenant_id=$1 AND user_id=$2 AND role<>'owner' RETURNING user_id",
      [ctx.tenant_id, id, req.body.active],
    );
    if (!r.rowCount) fail(404, "NOT_FOUND");
    await audit(client, ctx, "membership.changed", id, {
      active: req.body.active,
      ...(req.body.active ? {} : { released_offers: released.offers, fallback_jobs: released.fallback_jobs }),
    });
    return { ok: true, released_offers: released.offers, fallback_jobs: released.fallback_jobs };
  });
}
module.exports = {
  rateLimit,
  installAuth,
  context,
  roles,
  cookie,
  passwordHash,
  passwordMatches,
  newSession,
};
