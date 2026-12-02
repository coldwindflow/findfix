// Integrated local preview: serves the built site AND forwards ONLY the allowlisted public pre-registration
// routes to a Core App instance, under ONE origin (the Core API is same-origin only).
// This is the reference behaviour for the N0 reverse proxy (docs/INTEGRATION.md): any other /api path,
// the application shell, tenant/platform pages and admin routes are NOT reachable through the website origin.
//
//   FINDFIX_API_UPSTREAM=http://127.0.0.1:3291 node scripts/serve-integrated.mjs [--port 3002] [--dir dist]
// Loopback only. Local preview/testing — never a production server.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { createHmac } from 'node:crypto';
import { publicApiAllowlist } from '../src/config/integration.mjs';
// Trusted ingress (Core c01defd): when FINDFIX_EDGE_KEY (64 hex, the origin's N0_EDGE_KEY) is set, every forwarded request is signed exactly
// like the production Worker does. Incoming X-FindFix-* headers are never forwarded (the header set is built from scratch).
const EDGE_KEY = process.env.FINDFIX_EDGE_KEY || '';
if (EDGE_KEY && !/^[0-9a-f]{64}$/.test(EDGE_KEY)) throw new Error('FINDFIX_EDGE_KEY must be 64 hex characters');
const sign = (ts, method, path, ip) => createHmac('sha256', Buffer.from(EDGE_KEY, 'hex')).update(`${ts}|${method}|${path}|${ip}`).digest('hex');

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const PORT = Number(arg('--port', process.env.PORT || 3002));
const ROOT = resolve(arg('--dir', 'dist'));
const NO_API = process.argv.includes('--no-api'); // behave like static hosting: every /api path is 404
const UPSTREAM = process.env.FINDFIX_API_UPSTREAM ? new URL(process.env.FINDFIX_API_UPSTREAM) : null;
if (UPSTREAM && !['127.0.0.1', 'localhost'].includes(UPSTREAM.hostname)) throw new Error('FINDFIX_API_UPSTREAM must be loopback for local preview');
const MAX_BODY = 16 * 1024;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.json': 'application/json' };
const allowed = (method, path) => publicApiAllowlist.some(([m, p]) => m === method && p === path);

function proxy(req, res, path) {
  if (!UPSTREAM) { res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end('{"error":"UPSTREAM_NOT_CONFIGURED"}'); }
  let size = 0; const chunks = [];
  req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { res.writeHead(413).end(); req.destroy(); } else chunks.push(c); });
  req.on('end', () => {
    if (res.writableEnded) return;
    const headers = { host: req.headers.host, accept: 'application/json', 'x-forwarded-for': req.socket.remoteAddress, 'x-forwarded-proto': 'http' };
    for (const h of ['origin', 'content-type', 'user-agent']) if (req.headers[h]) headers[h] = req.headers[h];
    if (EDGE_KEY) {
      const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
      const ts = String(Math.floor(Date.now() / 1000));
      Object.assign(headers, { 'x-findfix-client-ip': ip, 'x-findfix-edge-ts': ts, 'x-findfix-edge-sig': sign(ts, req.method, path, ip) });
    }
    const body = Buffer.concat(chunks);
    if (body.length) headers['content-length'] = body.length;
    const up = http.request({ hostname: UPSTREAM.hostname, port: UPSTREAM.port, method: req.method, path, headers, timeout: 15000 }, (r) => {
      const out = { 'Content-Type': r.headers['content-type'] || 'application/json', 'Cache-Control': 'no-store' };
      for (const h of ['retry-after', 'x-request-id']) if (r.headers[h]) out[h] = r.headers[h]; // N0 contract: Retry-After on 429, request id for support
      res.writeHead(r.statusCode, out);
      r.pipe(res);
    });
    up.on('timeout', () => up.destroy(new Error('timeout')));
    up.on('error', () => { if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' }); res.end('{"error":"UPSTREAM_UNAVAILABLE"}'); });
    up.end(body);
  });
}

// Production builds carry <dir>/_headers (Cloudflare Pages format, scripts/gen-headers.mjs); apply it locally so CSP and
// cache rules are exercised by the browser tests exactly as the host will serve them.
let RULES = [];
try {
  let cur = null;
  for (const line of (await readFile(join(ROOT, '_headers'), 'utf8')).split('\n')) {
    if (!line.trim()) continue;
    if (!/^\s/.test(line)) { cur = { pattern: line.trim(), headers: {} }; RULES.push(cur); } else if (cur) { const i = line.indexOf(':'); cur.headers[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  }
} catch { RULES = []; }
const ruleHeaders = (urlPath) => Object.assign({}, ...RULES.filter((r) => (r.pattern.endsWith('/*') ? urlPath.startsWith(r.pattern.slice(0, -1)) : urlPath === r.pattern)).map((r) => r.headers));

async function file(res, path, status = 200, urlPath = '/') {
  const data = await readFile(path);
  res.writeHead(status, { 'Content-Type': TYPES[extname(path)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY', ...ruleHeaders(urlPath) });
  res.end(data);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const path = decodeURIComponent(url.pathname);
  if (path.startsWith('/api/')) {
    if (!NO_API && allowed(req.method, path) && !url.search) return proxy(req, res, path);
    res.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end('{"error":"NOT_FOUND"}');
  }
  if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405).end(); return; }
  const safe = normalize(path).replace(/^([/\\])+/, '');
  if (safe.startsWith('..')) { res.writeHead(400).end(); return; }
  for (const cand of [join(ROOT, safe), join(ROOT, safe + '.html'), join(ROOT, safe, 'index.html')]) {
    try { if ((await stat(cand)).isFile()) return await file(res, cand, 200, path); } catch { /* try next */ }
  }
  return file(res, join(ROOT, '404.html'), 404).catch(() => res.writeHead(404).end());
});
server.listen(PORT, '127.0.0.1', () => console.log(`website + allowlisted API proxy on http://127.0.0.1:${PORT}` + (UPSTREAM ? ` → ${UPSTREAM.origin}` : ' (no upstream: API routes answer 503)')));
