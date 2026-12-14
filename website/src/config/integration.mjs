// INTEGRATION CONFIGURATION — Core Platform endpoints (docs/INTEGRATION.md).
// null = not delivered/verified. CTAs that depend on an endpoint stay hidden while it is null.

export const integration = {
  leadsEndpoint: null, // POST /v1/public/leads (superseded by the waitlist below)
  signupEndpoint: null, // POST /v1/public/signups
  // Sign-in for existing accounts (FF-WEB-V5-COMMERCIAL-001). Verified live 2026-12-14 against build 7d9e49e: /?login shows the business
  // sign-in form and states "ยังไม่เปิดรับสมัครบัญชีใหม่ในขณะนี้"; GET /api/public/release → signup_open:false, test_data_only:true.
  loginUrl: 'https://app.findfix.net/?login',
  // FindFix application (FINDFIX-SERVER-DEPLOYMENT-001). Verified by the Website Agent from the Internet on 2026-12-05 against release
  // c5176757: "/" open without Access, footer "FindFix Public Beta", "ยังไม่เปิดรับสมัครใช้งาน" shown before any submit, no sign-up or
  // booking controls, GET /api/public/release → {"channel":"public-beta","signup_open":false}; /platform.html behind Cloudflare Access.
  // Re-verified 2026-12-14 (build 7d9e49e): root = public Marketplace with a test-data notice; channel public-beta, signup_open false.
  // Only the root and /?login are linked. Storefronts, the waitlist, sign-up pages and the platform console are never linked from the website.
  // The label must stay honest to the live channel: viewing only, no claim that sign-up, real accounts or real bookings are open.
  app: { url: 'https://app.findfix.net/', label: 'เปิด FindFix Public Beta', verifiedRelease: '7d9e49e232ca232352e5144d44c634a9ab7f5992' },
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

// Human verification before an OTP request (Core c01defd, docs/N0_PREREGISTRATION.md §12; Founder decision D13). Only the PUBLIC site key
// lives here (from the build environment PUBLIC_TURNSTILE_SITE_KEY); the secret stays at the origin. null = no widget, no third-party script.
// The widget loads only on /register and only after the backend reports that collection is open.
const envKey = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.PUBLIC_TURNSTILE_SITE_KEY) || (typeof process !== 'undefined' && process.env && process.env.PUBLIC_TURNSTILE_SITE_KEY) || null;
export const turnstile = { siteKey: envKey || null, action: 'waitlist_otp', origin: 'https://challenges.cloudflare.com', script: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit' };

// The only API paths a public visitor can reach through the website origin (Phase G / N0).
export const publicApiAllowlist = [
  ['GET', '/api/public/waitlist/config'],
  ['POST', '/api/public/waitlist'],
  ['POST', '/api/public/waitlist/manage'],
];
