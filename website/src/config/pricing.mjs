// PRICING CONFIGURATION — set by the founder only. No amounts are invented here.
//   mode: null      → not decided (production gate fails; preview shows review slots)
//   mode: 'plans'   → render `plans`
//   mode: 'contact' → no public price list; pricing page invites contact (requires company contact)
// Plan shape: { id, name, price: { amountSatang, period: 'month'|'year', vat: 'excl'|'incl' }, summary, includes: [moduleId], highlight? }

export const pricing = {
  mode: null,
  plans: [],
  // Modules every plan includes (rendered as the "included" list). Must be visible modules.
  core: ['booking', 'field', 'customers', 'catalog', 'portal', 'finance', 'warranty', 'team'],
};

// FOUNDER-APPROVED LAUNCH COMMERCIAL MODEL (FINDFIX-WEB-INTEGRATION-001, 2026-12-05): terms for adoption and market testing.
// Publication to the public site needs a separate Founder approval → publicApproved. No payment is collected in this release.
// Preview builds show it (for review); production renders it only when publicApproved === true.
export const launchModel = {
  publicApproved: false,
  plans: [
    { id: 'free', name: 'FINDFIX FREE', monthlyTHB: 0, branches: 1, technicians: 3, jobsPerMonth: 100, marketplaceCommissionPct: 12 },
    { id: 'business', name: 'FINDFIX BUSINESS', monthlyTHB: 399, branches: 1, technicians: 5, jobsPerMonth: 300, marketplaceCommissionPct: 10, highlight: true },
    { id: 'team', name: 'FINDFIX TEAM', monthlyTHB: 899, branches: 3, technicians: 15, jobsPerMonth: 1000, marketplaceCommissionPct: 8 },
  ],
  ownJobCommissionPct: 0, // jobs the business finds itself: no commission, every plan
  enterprise: 'ตามสัญญา',
};

export const formatTHB = (satang) => new Intl.NumberFormat('th-TH', { style: 'currency', currency: 'THB', maximumFractionDigits: 0 }).format(satang / 100);
