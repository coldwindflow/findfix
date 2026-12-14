// FEATURE CONFIGURATION (internal — never rendered as text on the site).
//   status : live | beta | building | planned   — the real state of the Core Application
//   beta = deployed and tested in the Controlled Synthetic Public Beta (app.findfix.net, Core b9ff849): synthetic data only,
//          sign-up closed, no real charges. NOT sold. live = commercially open (Founder activation), never set by an agent.
//   visible: whether the module is presented on the website at all
// Release rule (scripts/release.mjs): a PRODUCTION build fails if any visible module is not 'live'.
// Preview builds show the final commercial layout so the founder can review it.

export const features = {
  booking: { status: 'beta', visible: true },
  field: { status: 'beta', visible: true },
  customers: { status: 'beta', visible: true },
  catalog: { status: 'beta', visible: true },
  portal: { status: 'beta', visible: true },
  finance: { status: 'beta', visible: true },
  warranty: { status: 'beta', visible: true },
  team: { status: 'beta', visible: true },
  stock: { status: 'planned', visible: false },
  marketing: { status: 'planned', visible: false },
  billing: { status: 'planned', visible: false },
  domain: { status: 'planned', visible: false },
};

// Product family (src/content/products.mjs). Same rule: a visible product must be 'live' before a production release.
export const products = {
  marketplace: { status: 'beta', visible: true },
  partner: { status: 'beta', visible: true },
  business: { status: 'beta', visible: true },
  growth: { status: 'beta', visible: true },
  pay: { status: 'beta', visible: true },
  pro: { status: 'beta', visible: true },
};

export const STATUSES = ['live', 'beta', 'building', 'planned'];
export const isVisible = (id) => Boolean(features[id]?.visible);
export const isProductVisible = (id) => Boolean(products[id]?.visible);
