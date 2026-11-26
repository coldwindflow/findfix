// Release gate shared by astro.config.mjs and the production build script.
const LOCAL = /^(localhost|127\.|0\.0\.0\.0|\[?::1\]?$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|.*\.(local|localhost|internal|test|invalid|example)$)/i;

export function validateSiteUrl(raw) {
  if (!raw) return 'SITE_URL is required for a production build (the founder-confirmed public https origin).';
  let u;
  try { u = new URL(raw); } catch { return `SITE_URL is not a valid URL: ${raw}`; }
  if (u.protocol !== 'https:') return `SITE_URL must use https: ${raw}`;
  if (LOCAL.test(u.hostname) || !u.hostname.includes('.')) return `SITE_URL must be a public domain, not a local/private/placeholder host: ${u.hostname}`;
  if (u.pathname !== '/' || u.search || u.hash) return `SITE_URL must be an origin only (no path, query or hash): ${raw}`;
  return null;
}

export function resolveRelease(env) {
  const production = env.FINDFIX_RELEASE === 'production';
  if (!production) return { production, site: 'http://127.0.0.1:3001' };
  const problem = validateSiteUrl(env.SITE_URL);
  if (problem) throw new Error(`[release] ${problem}`);
  return { production, site: new URL(env.SITE_URL).origin };
}
