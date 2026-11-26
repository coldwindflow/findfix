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

export const formatTHB = (satang) => new Intl.NumberFormat('th-TH', { style: 'currency', currency: 'THB', maximumFractionDigits: 0 }).format(satang / 100);
