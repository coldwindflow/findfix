// Writes <dist>/_headers (Cloudflare Pages format) for a production build: security headers on every response and a cache
// policy per asset class. The Content-Security-Policy allows exactly the inline scripts present in the built HTML (SHA-256
// hashes), no third-party origin, no framing. HSTS is set WITHOUT includeSubDomains so unrelated subdomains are unaffected.
//   node scripts/gen-headers.mjs [distDir]
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export function inlineScriptHashes(dir) {
  const hashes = new Set();
  const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (f.endsWith('.html')) scan(readFileSync(p, 'utf8')); } };
  const scan = (html) => { for (const m of html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g)) { const attrs = m[1] ?? ''; if (/\ssrc=/.test(attrs) || /type="application\/ld\+json"/.test(attrs) || !m[2].trim()) continue; hashes.add(`'sha256-${createHash('sha256').update(m[2]).digest('base64')}'`); } };
  walk(dir);
  return [...hashes].sort();
}

export function headersFile(dir, { turnstile = false } = {}) {
  const ts = turnstile ? ' https://challenges.cloudflare.com' : ''; // only when the build carries a Turnstile site key (D13)
  const csp = [
    "default-src 'self'", `script-src 'self'${ts} ${inlineScriptHashes(dir).join(' ')}`.trim(), ...(turnstile ? ['frame-src https://challenges.cloudflare.com'] : []), "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "font-src 'self'",
    "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "object-src 'none'", 'upgrade-insecure-requests',
  ].join('; ');
  return `/*
  Content-Security-Policy: ${csp}
  Strict-Transport-Security: max-age=31536000
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()
  Cross-Origin-Opener-Policy: same-origin
  Cache-Control: public, max-age=0, must-revalidate, no-transform
/_astro/*
  Cache-Control: public, max-age=31536000, immutable
/media/*
  Cache-Control: public, max-age=604800
/product/*
  Cache-Control: public, max-age=604800
/findfix-logo.jpeg
  Cache-Control: public, max-age=604800
/api/*
  Cache-Control: no-store
`;
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/').replace(/^\//, '')}` || process.argv[1]?.endsWith('gen-headers.mjs')) {
  const dir = process.argv[2] || 'dist';
  writeFileSync(join(dir, '_headers'), headersFile(dir));
  console.log(`[headers] ${join(dir, '_headers')} written (${inlineScriptHashes(dir).length} inline script hash(es))`);
}
