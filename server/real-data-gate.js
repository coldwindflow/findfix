"use strict";
// FF-PUBLIC-TRUST-001: fail-closed activation gate for REAL production data.
//
// Today no deployable mode can hold real data: config.js refuses every mode except local development/test and synthetic staging, and every staging
// deployment is treated as test data by server/public-trust.js whatever FINDFIX_PUBLIC_BETA says. Turning the Beta flag off therefore never turns a
// synthetic database into a real one. A future real-production mode (a separate, Founder-authorized change) must call checkRealDataGate() at start-up and
// refuse to start unless it passes. Nothing is inferred: a database is "real" only when ALL of these hold, otherwise it is synthetic or unknown:
//   G1  platform_settings.data_environment = "REAL" (written only by `scripts/real-data-gate.js mark-real`, owner credentials, after G2-G5 pass)
//   G2  no user with an @example.test address (the Beta guard and staging admit only such addresses, so any of them proves synthetic data)
//   G3  no provider verification or qualification review made with the SYNTHETIC_FIXTURE method
//   G4  platform_settings.synthetic_verification_allowed is false
//   G5  the process environment has neither FINDFIX_PUBLIC_BETA=true nor FINDFIX_STAGING_SYNTHETIC_ONLY=true
// Fixture providers verified through MANUAL_REVIEW by synthetic platform accounts (the Beta fixture) have no marker of their own; they are caught by G2
// because every account that created or verified them has an @example.test address. A database that fails G2 must be replaced by a new empty database
// (N0 plan A1: pre-registration and real data live in their own database), never cleaned in place.

const SYNTHETIC_EMAIL = "%@example.test";

async function checkRealDataGate(query, env = process.env) {
  const one = async (sql) => (await query(sql)).rows[0];
  const failures = [];
  const marker = (await one("SELECT value FROM platform_settings WHERE key='data_environment'"))?.value;
  if (marker !== "REAL") failures.push({ id: "G1", reason: "DATA_ENVIRONMENT_NOT_REAL", detail: marker === undefined ? "marker missing (treated as synthetic)" : String(marker) });
  const synth = (await one("SELECT count(*)::int n FROM users WHERE lower(email) LIKE '" + SYNTHETIC_EMAIL + "'")).n;
  if (synth > 0) failures.push({ id: "G2", reason: "SYNTHETIC_ACCOUNTS_PRESENT", detail: `${synth} user(s) with an @example.test address` });
  const fx = (await one("SELECT (SELECT count(*) FROM provider_profiles WHERE verification_method='SYNTHETIC_FIXTURE')::int + (SELECT count(*) FROM provider_qualifications WHERE review_method='SYNTHETIC_FIXTURE')::int AS n")).n;
  if (fx > 0) failures.push({ id: "G3", reason: "SYNTHETIC_VERIFICATION_PRESENT", detail: `${fx} row(s)` });
  const allowed = (await one("SELECT value FROM platform_settings WHERE key='synthetic_verification_allowed'"))?.value;
  if (allowed !== false) failures.push({ id: "G4", reason: "SYNTHETIC_VERIFICATION_STILL_ALLOWED", detail: String(allowed) });
  if (env.FINDFIX_PUBLIC_BETA === "true" || env.FINDFIX_STAGING_SYNTHETIC_ONLY === "true") failures.push({ id: "G5", reason: "SYNTHETIC_ENVIRONMENT_FLAGS_SET", detail: "FINDFIX_PUBLIC_BETA / FINDFIX_STAGING_SYNTHETIC_ONLY" });
  return { ok: failures.length === 0, failures };
}

// Writes the marker only when G2-G5 already hold (G1 is the marker itself). Returns the check result after writing.
async function markReal(query, env = process.env) {
  const before = await checkRealDataGate(query, env);
  const blocking = before.failures.filter((f) => f.id !== "G1");
  if (blocking.length) return { ok: false, failures: blocking, written: false };
  await query("INSERT INTO platform_settings(key,value) VALUES('data_environment','\"REAL\"') ON CONFLICT(key) DO UPDATE SET value='\"REAL\"',updated_at=now()");
  const after = await checkRealDataGate(query, env);
  return { ...after, written: true };
}

module.exports = { checkRealDataGate, markReal };
