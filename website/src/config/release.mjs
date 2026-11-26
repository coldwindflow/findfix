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

export const hasContact = () => Boolean(company.email || company.phone || company.lineId);
