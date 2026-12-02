// Campaign link builder. Produces ONLY links whose attribution survives end to end: the site keeps utm_source/utm_medium/utm_campaign/
// variant/ref in the visitor's tab (sessionStorage) and sends them solely with a registration; the Core API stores exactly these keys
// when they match /^[A-Za-z0-9_.-]{1,40}$/ (server/acquisition.js cleanSource) and drops anything else silently — so invalid values
// are rejected here instead. No cookies, no third-party tracking, no page-view analytics.
//   node scripts/campaign-links.mjs                       prints the standard Founding Technician links
//   node scripts/campaign-links.mjs <source> <medium> <campaign> [type] [path]
export const SAFE = /^[A-Za-z0-9_.-]{1,40}$/;
export const KIND_PARAM = ['technician', 'business', 'corporate', 'customer']; // /register?type=… (src/config/integration.mjs → applicantKinds)
export const PATHS = ['/', '/founding', '/register', '/marketplace', '/partner', '/business', '/growth', '/pay', '/pro', '/features', '/how-it-works', '/faq'];
const BASE = 'https://findfix.net';

export function campaignUrl({ path = '/register', source, medium, campaign, variant, type, ref, base = BASE }) {
  if (!PATHS.includes(path)) throw new Error(`path not allowed: ${path}`);
  const q = new URLSearchParams();
  for (const [k, v] of [['utm_source', source], ['utm_medium', medium], ['utm_campaign', campaign], ['variant', variant]]) {
    if (v === undefined) continue;
    if (!SAFE.test(v)) throw new Error(`${k} must match ${SAFE} (got "${v}"): the Core would drop it silently`);
    q.set(k, v);
  }
  if (type !== undefined) { if (!KIND_PARAM.includes(type)) throw new Error(`type must be one of ${KIND_PARAM.join('|')}`); q.set('type', type); }
  if (ref !== undefined) { if (!/^[A-Z0-9]{8}$/.test(ref)) throw new Error('ref must be the 8-character code shown after a real registration'); q.set('ref', ref); }
  const qs = q.toString();
  return `${base}${path}${qs ? '?' + qs : ''}`;
}

// Standard channels. `medium` follows the usual UTM meaning; sources are lowercase channel names.
export const channels = [['facebook', 'social'], ['line', 'social'], ['instagram', 'social'], ['tiktok', 'social'], ['youtube', 'social'], ['email', 'email'], ['qr', 'print'], ['flyer', 'print'], ['partner', 'referral']];
export function foundingLinks(base = BASE) {
  return channels.map(([source, medium]) => ({ source, medium, url: campaignUrl({ path: '/founding', source, medium, campaign: 'founding-tech', variant: 'founding-1000', base }) }));
}

if (process.argv[1]?.endsWith('campaign-links.mjs')) {
  const [source, medium, campaign, type, path] = process.argv.slice(2);
  if (source) console.log(campaignUrl({ path: path || '/register', source, medium, campaign, type, variant: campaign?.startsWith('founding') ? 'founding-1000' : undefined }));
  else for (const l of foundingLinks()) console.log(`${l.source.padEnd(10)} ${l.url}`);
}
