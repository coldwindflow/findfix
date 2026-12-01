// INTEGRATION CONFIGURATION — Core Platform endpoints (docs/INTEGRATION.md).
// null = not delivered/verified. CTAs that depend on an endpoint stay hidden while it is null.

export const integration = {
  leadsEndpoint: null, // POST /v1/public/leads (superseded by the waitlist below)
  signupEndpoint: null, // POST /v1/public/signups
  loginUrl: null, // Core sign-in URL
  // Pre-registration: the existing M06–M07 waitlist API, read-only inspected at FindFix commit 1e3b82e
  // (server/acquisition.js). Same-origin only: the site must be served with a reverse proxy that forwards
  // exactly these public routes (scripts/serve-integrated.mjs is the reference allowlist). Verified end to end
  // against a synthetic database (tests/register.mjs). Collection itself stays OFF in the Core App until the
  // Founder activates the privacy notice and the owner switch `waitlist_collection_active`.
  waitlist: {
    config: '/api/public/waitlist/config', // GET  → { open, processing_notice, marketing_notice } | { open:false, reason }
    submit: '/api/public/waitlist', //        POST → 202 { challenge_id } (OTP sent) → POST + code → 201 { accepted, ref_code?, manage_code? }
    manage: '/api/public/waitlist/manage', // POST { manage_code, action: export | withdraw_marketing | grant_marketing | delete }
    kinds: ['TECHNICIAN', 'BUSINESS'], //   the only applicant types the API accepts
  },
};

// The only API paths a public visitor can reach through the website origin (Phase G / N0).
export const publicApiAllowlist = [
  ['GET', '/api/public/waitlist/config'],
  ['POST', '/api/public/waitlist'],
  ['POST', '/api/public/waitlist/manage'],
];
