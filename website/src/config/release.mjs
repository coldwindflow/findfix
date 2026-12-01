// RELEASE CONFIGURATION — company facts and launch approvals. Only the founder fills these.
// Nothing here is invented. Empty values render as nothing in production (and fail the release gate);
// in preview builds they render as clearly marked review slots.

export const company = {
  // Official public channels. null = not confirmed.
  email: null,
  phone: null,
  lineId: null,
  address: null,
  hours: null,
};

export const legal = {
  approved: false, // founder + legal counsel sign-off of docs/legal/*
  privacyPath: null, // e.g. '/privacy' once an approved page exists
  termsPath: null,
};

// Pre-launch approvals (FND-08 / FND-11). Pages render honestly without them; a production build refuses.
export const prelaunch = {
  waitlistApproved: false, // privacy notice text, legal basis, retention and marketing wording approved + collection switched on in the Core App
  foundingTermsApproved: false, // Founding Technician 1000: terms, eligibility, benefits and limits (none are stated on the site until approved)
  // N0 profile requirements (scripts/release.mjs). None is granted; each needs evidence or a Founder decision.
  registrationTermsApproved: false, // docs/legal/REGISTRATION_TERMS_DRAFT.md approved by Founder + counsel
  retentionApproved: false, // retention period for pre-registration data (the Core App has no default)
  campaignWordingApproved: false, // Founding Technician 1000 and other campaign copy
  otpProductionVerified: false, // provider chosen, SPF/DKIM/DMARC, a real delivery verified on the release host
  securityReviewPassed: false, // independent review of the N0 scope (Core docs/N0_PREREGISTRATION.md §10) + website proxy
  infrastructureVerified: false, // N0 edge + 3-route proxy + TLS + `npm run n0:readiness` PASS on the release host
  // Founder authorization to OPEN public registration (the Core owner switch is separate and also OFF).
  // While false the site never says registration is open; /register always shows the real backend state.
  registrationAuthorized: false,
  productScreensApproved: false, // Founder accepts the FINDFIX-UAT-001 screens shown on product pages (gallery: founder_acceptance pending)
};

export const hasContact =() => Boolean(company.email || company.phone || company.lineId);
