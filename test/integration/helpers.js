const { database } = require("../../server/db");
const { createApp } = require("../../server/app");
const { config } = require("../../server/config");
const crypto = require("node:crypto");
async function harness(overrides = {}) {
  const settings = { ...config(), ...overrides };
  const db = database(settings.databaseUrl);
  // Dedicated loopback listener; origin/Host checks still enforced.
  let domainTime = null;
  const server = createApp(db, settings, {
    now: () => domainTime || new Date(),
  }).listen(settings.port, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  // Letters only: a random hex prefix holds 9+ digits in a row in ~3% of runs, which the Public Beta guard rightly treats as a real phone/ID
  // number (REAL_DATA_NOT_APPROVED). Synthetic identifiers must not look like contact numbers.
  const prefix = [...crypto.randomBytes(12)].map((b) => "abcdefghijklmnopqrstuvwxyz"[b % 26]).join("");
  const commandVersions = new Map();
  async function request(method, path, body, session = {}, headers = {}) {
    const target = path.match(/^\/api\/jobs\/([a-f0-9-]{36})\//i);
    if (
      method === "POST" &&
      target &&
      body &&
      !Object.hasOwn(body, "expected_version")
    ) {
      // Test client follows the same read/version/command contract as the browser.
      const replay = crypto
        .createHash("sha256")
        .update(
          (session.cookie || "") +
            path +
            JSON.stringify(body) +
            (headers["Idempotency-Key"] || crypto.randomUUID()),
        )
        .digest("hex");
      let version = commandVersions.get(replay);
      if (version === undefined) {
        const current = await request(
          "GET",
          `/api/jobs/${target[1]}`,
          undefined,
          session,
        );
        version = current.status === 200 ? current.data.version : undefined;
        if (version === undefined && path.endsWith("/offer")) {
          const offers = await request(
            "GET",
            "/api/offers",
            undefined,
            session,
          );
          if (offers.status === 200)
            version = offers.data.find(
              (o) => o.job_id === target[1],
            )?.job_version;
        }
        if (version !== undefined) commandVersions.set(replay, version);
      }
      body = { ...body, expected_version: version };
    }
    const r = await fetch(`${settings.origin}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        Origin: settings.origin,
        ...(session.cookie
          ? { Cookie: session.cookie, "X-CSRF-Token": session.csrf }
          : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data = await r.json();
    return {
      status: r.status,
      data,
      cookie: r.headers.get("set-cookie")?.split(";")[0],
    };
  }
  async function register(suffix = "a") {
    const slug = `test-${prefix}-${suffix}`;
    const mail = `${slug}@example.test`;
    const r = await request("POST", "/api/register", {
      email: mail,
      password: "Synthetic-password-123",
      name: "Synthetic owner",
      tenant_name: "Synthetic tenant " + suffix,
      slug,
    });
    if (r.status !== 201) throw new Error(JSON.stringify(r));
    return {
      ...r.data,
      slug,
      email: mail,
      cookie: r.cookie,
      csrf: r.data.csrf_token,
    };
  }
  async function invite(owner, role, suffix = role) {
    const invitation = await request(
      "POST",
      "/api/invitations",
      { email: `${prefix}-${suffix}@example.test`, role },
      owner,
    );
    if (invitation.status !== 201) throw new Error(JSON.stringify(invitation));
    const secret = new URL(invitation.data.invitation_url).hash.slice(8);
    const accepted = await request("POST", "/api/invitations/accept", {
      token: secret,
      name: `Synthetic ${role}`,
      password: "Synthetic-password-123",
    });
    if (accepted.status !== 201) throw new Error(JSON.stringify(accepted));
    return {
      ...accepted.data,
      cookie: accepted.cookie,
      csrf: accepted.data.csrf_token,
    };
  }
  const tenantTx = (session, work) =>
    db.tx(null, async (client) => {
      await require("../../server/auth").context(client, {
        headers: { cookie: session.cookie },
        method: "GET",
      });
      return work(client);
    });
  return {
    db,
    tenantTx,
    request,
    register,
    invite,
    setTime: (value) => {
      domainTime = value ? new Date(value) : null;
    },
    close: async () => {
      await new Promise((r) => server.close(r));
      await db.pool.end();
    },
  };
}
module.exports = { harness };
