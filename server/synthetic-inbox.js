"use strict";
// SYS-03: the synthetic OTP channel of a SYNTHETIC-ONLY deployment (Public Beta / restricted UAT). It is the "e-mail provider" of the Core application there:
//   - it sends nothing anywhere; the code is kept in memory for ten minutes and shown only to the person who asked for it, on the registration page;
//   - it accepts only @example.test recipients (the Beta guard already refuses every other address on every write), so no code can ever address a real person;
//   - it is never installed in a deployment that can hold real data (server/app.js installs it only for publicBeta + syntheticOnly; the N0 edge never does).
const { fail } = require("./lib");
const TTL_MS = 10 * 60 * 1000, MAX = 500;
const SYNTHETIC = /^[^\s@]+@example\.test$/i;

function createSyntheticInbox({ now = () => Date.now() } = {}) {
  const rows = []; // { to, code, at }
  const prune = () => { const cut = now() - TTL_MS; while (rows.length && (rows[0].at < cut || rows.length > MAX)) rows.shift(); };
  return {
    adapter: {
      name: "synthetic-inbox", contact_kinds: ["EMAIL"],
      async send({ to, kind, code }) {
        if (kind !== "EMAIL") fail(400, "CONTACT_KIND_NOT_SUPPORTED");
        if (typeof to !== "string" || !SYNTHETIC.test(to)) fail(503, "OTP_DELIVERY_FAILED");
        rows.push({ to: to.toLowerCase(), code, at: now() }); prune();
      },
    },
    // The latest code for one synthetic address, or null. There is no listing: a caller must already know the address it asked a code for.
    latest(to) {
      prune();
      if (typeof to !== "string" || !SYNTHETIC.test(to)) return null;
      const hit = [...rows].reverse().find((r) => r.to === to.toLowerCase());
      return hit ? { code: hit.code, at: new Date(hit.at).toISOString() } : null;
    },
  };
}
// The OTP registry of a process is global (server/integrations.js), so the synthetic inbox is one per process too.
let shared = null;
const sharedInbox = () => (shared ||= createSyntheticInbox());
module.exports = { createSyntheticInbox, sharedInbox, SYNTHETIC };
