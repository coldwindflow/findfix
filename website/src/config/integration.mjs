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
    // Applicant types the Core API is VERIFIED to accept: FINDFIX-N0-CORE-001 @ 9ab462f (migration 056,
    // server/acquisition.js APPLICANT_KINDS, docs/N0_PREREGISTRATION.md §4–5), verified by tests/register.mjs.
    verifiedKinds: ['TECHNICIAN', 'BUSINESS', 'CORPORATE_CUSTOMER', 'CONSUMER'],
    // Before 9ab462f the config answer had no applicant_kinds/contact_kinds; the form then falls back to these.
    legacyKinds: ['TECHNICIAN', 'BUSINESS'],
    legacyContactKinds: ['EMAIL', 'PHONE'],
  },
  coreCommit: '9ab462f',
};

// Applicant types the website knows how to present. The backend is the source of truth at run time: /register
// shows only the kinds listed in GET config `applicant_kinds` (and only those enabled here). `enabled` must be a
// subset of waitlist.verifiedKinds (tests/config.test.mjs).
export const applicantKinds = [
  { code: 'TECHNICIAN', param: 'technician', label: 'ช่างอิสระ', hint: 'รับงานและบริหารงานของตัวเอง', nameLabel: 'ชื่อของคุณ', enabled: true },
  { code: 'BUSINESS', param: 'business', label: 'ธุรกิจบริการ', hint: 'มีทีมช่างหรือร้านให้บริการ', nameLabel: 'ชื่อธุรกิจ', enabled: true },
  { code: 'CORPORATE_CUSTOMER', param: 'corporate', label: 'ลูกค้าองค์กร', hint: 'ต้องการบริการช่างสำหรับองค์กรหรืออาคาร', nameLabel: 'ชื่อองค์กร', enabled: true },
  { code: 'CONSUMER', param: 'customer', label: 'ผู้ใช้บริการทั่วไป', hint: 'ต้องการใช้บริการช่างที่บ้านหรือที่พัก', nameLabel: 'ชื่อหรือชื่อเล่น', enabled: true },
];
export const enabledKinds = applicantKinds.filter((k) => k.enabled);

// The only API paths a public visitor can reach through the website origin (Phase G / N0).
export const publicApiAllowlist = [
  ['GET', '/api/public/waitlist/config'],
  ['POST', '/api/public/waitlist'],
  ['POST', '/api/public/waitlist/manage'],
];
