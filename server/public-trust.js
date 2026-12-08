"use strict";
// FF-PUBLIC-TRUST-001: public data policy for trust claims, enforced in the backend for every public projection.
//
// A deployment that runs with FINDFIX_PUBLIC_BETA only ever holds test data (server/beta-guard.js refuses real contact data on every write).
// Every provider, qualification, review and "verified" mark in it is a fixture, however it was entered: the Beta fixture verified its providers
// through the MANUAL_REVIEW path using synthetic platform accounts, so the database cannot tell them from a real review. The public projections
// therefore never present anything in such a deployment as real:
//   - verified is false, no qualification is listed as verified and no rating is shown;
//   - every item carries test_data: true, which the interface must show as "test data";
//   - "bookable" keeps the eligibility the database already decides (public projection of provider_eligible), so the sandbox Marketplace
//     keeps working for testers. Synthetic verification itself is unchanged: this module only controls what the public is told.
// Outside such a deployment the values are unchanged (bookable equals verified, test_data is false).

function publicTrust(config) {
  const testData = Boolean(config && config.publicBeta);

  // A provider card, detail or comparison row produced by the public projection functions.
  const item = (it) => {
    if (!it || typeof it !== "object" || Array.isArray(it)) return it;
    const real = it.verified === true;
    const out = { ...it, verified: testData ? false : real, bookable: real, test_data: testData };
    if (testData) {
      if ("qualifications" in out) out.qualifications = [];
      if ("reviews" in out) out.reviews = null;
    }
    return out;
  };
  const items = (list) => (Array.isArray(list) ? list.map(item) : list);

  // The provider facts a signed-in consumer sees beside a quotation.
  const quoteProvider = (p) => {
    if (!p || typeof p !== "object") return p;
    const real = p.verification === "VERIFIED" && p.verification_method === "MANUAL_REVIEW";
    return testData
      ? { ...p, verification: "UNVERIFIED", verification_method: null, verified: false, test_data: true }
      : { ...p, verified: real, test_data: false };
  };

  return { testData, item, items, quoteProvider };
}

module.exports = { publicTrust };
