// FEATURE CONFIGURATION (internal — never rendered as text on the site).
//   status : live | beta | building | planned   — the real state of the Core Application
//   visible: whether the module is presented on the website at all
// Release rule (scripts/release.mjs): a PRODUCTION build fails if any visible module is not 'live'.
// Preview builds show the final commercial layout so the founder can review it.

export const features = {
  booking: { status: 'building', visible: true },
  field: { status: 'building', visible: true },
  customers: { status: 'building', visible: true },
  catalog: { status: 'building', visible: true },
  portal: { status: 'building', visible: true },
  finance: { status: 'building', visible: true },
  warranty: { status: 'building', visible: true },
  team: { status: 'building', visible: true },
  stock: { status: 'planned', visible: false },
  marketing: { status: 'planned', visible: false },
  billing: { status: 'planned', visible: false },
  domain: { status: 'planned', visible: false },
  marketplace: { status: 'planned', visible: false },
};

export const STATUSES = ['live', 'beta', 'building', 'planned'];
export const isVisible = (id) => Boolean(features[id]?.visible);
