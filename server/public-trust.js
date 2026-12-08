"use strict";
// FF-PUBLIC-TRUST-001: public data policy for trust claims, enforced in the backend for every public projection.
//
// Every deployable mode today holds synthetic data only (staging requires FINDFIX_STAGING_SYNTHETIC_ONLY; the Public Beta guard in
// server/beta-guard.js refuses real contact data on every write; config.js refuses any other mode). Every provider, qualification, review and
// "verified" mark in such a deployment is a fixture, however it was entered: the Beta fixture verified its providers through the MANUAL_REVIEW path
// using synthetic platform accounts, so the database cannot tell them from a real review. The public projections therefore never present
// anything in a synthetic deployment as real:
//   - verified is false, no qualification is listed as verified and no rating is shown;
//   - every item carries test_data: true, which the interface must show as "test data";
//   - "bookable" is only a DISPLAY of the eligibility the database itself enforces at booking time (public.provider_eligible: ACTIVE, VERIFIED and
//     either manual review or an explicitly allowed synthetic verification). It is computed per request from the database, never taken from the
//     client, and every booking/quotation function re-checks provider_eligible itself, so it opens nothing and bypasses no gate.
// Real production is a different matter and is NOT inferred from the absence of these flags: see server/real-data-gate.js (fail-closed activation gate).

function publicTrust(config) {
  const testData = Boolean(config && (config.publicBeta || config.mode === "staging"));

  // A provider card, detail or comparison row produced by the public projection functions. `ok` = database eligibility of that provider.
  const item = (it, ok) => {
    if (!it || typeof it !== "object" || Array.isArray(it)) return it;
    const out = { ...it, verified: testData ? false : it.verified === true, bookable: ok === true, test_data: testData };
    if (testData) {
      if ("qualifications" in out) out.qualifications = [];
      if ("reviews" in out) out.reviews = null;
    }
    return out;
  };
  const slugOf = (it) => (it && (it.slug || it.provider_slug)) || null;
  const items = (list, eligible) => (Array.isArray(list) ? list.map((it) => item(it, eligible && eligible.get(slugOf(it)))) : list);

  // Eligibility per slug in one query: the same definer functions the booking paths use. `query(sql, args)` returns { rows }.
  const eligibility = async (query, slugs) => {
    const list = [...new Set((slugs || []).filter((s) => typeof s === "string" && s))];
    if (!list.length) return new Map();
    const r = await query("SELECT s AS slug, public.provider_eligible(public.public_provider_id(s)) AS ok FROM unnest($1::text[]) AS s", [list]);
    return new Map(r.rows.map((x) => [x.slug, x.ok === true]));
  };

  // The provider facts a signed-in consumer sees beside a quotation.
  const quoteProvider = (p) => {
    if (!p || typeof p !== "object") return p;
    const real = p.verification === "VERIFIED" && p.verification_method === "MANUAL_REVIEW";
    return testData
      ? { ...p, verification: "UNVERIFIED", verification_method: null, verified: false, test_data: true }
      : { ...p, verified: real, test_data: false };
  };

  // A synthetic-only deployment (staging flag) may open the registration page for synthetic contacts: the synthetic OTP channel is installed there and the Beta guard
  // refuses any real contact. A test-data deployment without that flag keeps the form closed.
  const syntheticRegistration = Boolean(testData && config && config.syntheticOnly === true);
  return { testData, syntheticRegistration, item, items, eligibility, quoteProvider };
}

module.exports = { publicTrust };
