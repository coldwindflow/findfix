// Public accessibility check for the REAL domain — no DNS overrides, no forced IPs, no custom Host headers.
// Replaces "smoke test with RESOLVE_VIA" as evidence of public reachability (that option only proves the origin works).
//   node tests/public-access.mjs [domain=findfix.net]     exit 1 on any FAIL
// 1 registry: delegation, status, DNSSEC (RDAP)        2 authoritative answers vs the system resolver and 3 public resolvers (A and AAAA)
// 3 plain HTTPS/HTTP/redirects through the system resolver  4 independent external networks (Globalping probes use THEIR OWN resolvers)
import { Resolver, lookup as dnsLookup } from 'node:dns/promises';

const domain = process.argv[2] || 'findfix.net';
const hosts = [domain, `www.${domain}`];
const rows = []; const add = (ok, name, detail = '') => { rows.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`); };
const inCidr4 = (ip, base, bits) => { const n = (x) => x.split('.').reduce((a, b) => (a << 8 | Number(b)) >>> 0, 0); const m = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0; return (n(ip) & m) === (n(base) & m); };
const isCloudflare = (ip) => (ip.includes(':') ? ip.toLowerCase().startsWith('2606:4700:') : inCidr4(ip, '104.16.0.0', 13) || inCidr4(ip, '172.64.0.0', 13));
const resolverFor = (server) => { const r = new Resolver({ timeout: 4000, tries: 2 }); r.setServers([server]); return r; };
const answers = async (r, host, type) => { try { return await (type === 'A' ? r.resolve4(host) : r.resolve6(host)); } catch (e) { return []; } };

// 1 — registry (RDAP): delegation, no hold, DNSSEC state
{
  const tld = domain.split('.').pop();
  const r = await fetch(`https://rdap.verisign.com/${tld}/v1/domain/${domain}`, { headers: { accept: 'application/rdap+json' } }).then((x) => x.json()).catch(() => null);
  const ns = (r?.nameservers || []).map((n) => n.ldhName.toLowerCase());
  add(ns.length >= 2, 'registry delegation lists nameservers', ns.join(', '));
  add(!(r?.status || []).some((s) => /hold|pending delete|redemption/i.test(s)), 'no registry/registrar hold', (r?.status || []).join(', '));
  add(r?.secureDNS?.delegationSigned === false || (r?.secureDNS?.dsData || []).length > 0, 'DNSSEC state is consistent', r?.secureDNS?.delegationSigned === false ? 'unsigned delegation (no DS published): nothing to mismatch' : 'DS present — compare with the zone key');
  var nameservers = ns;
}
// 2 — authoritative vs system vs public resolvers
const auth = [];
for (const n of nameservers) { const ip = (await answers(resolverFor('1.1.1.1'), n, 'A'))[0]; if (ip) auth.push(ip); }
const resolvers = { authoritative: auth[0], 'cloudflare 1.1.1.1': '1.1.1.1', 'google 8.8.8.8': '8.8.8.8', 'quad9 9.9.9.9': '9.9.9.9' };
for (const h of hosts) for (const t of ['A', 'AAAA']) {
  for (const [label, server] of Object.entries(resolvers)) { const a = server ? await answers(resolverFor(server), h, t) : []; add(a.length > 0 && a.every(isCloudflare), `${label}: ${h} ${t}`, a.join(', ') || 'NO ANSWER'); }
  const sys = (await dnsLookup(h, { all: true, family: t === 'A' ? 4 : 6 }).catch(() => [])).map((x) => x.address);
  add(sys.length > 0 && sys.every(isCloudflare), `system resolver: ${h} ${t}`, sys.join(', ') || 'NO ANSWER (negative cache or resolver fault)');
}
// 3 — plain requests through the system resolver (global fetch: no dispatcher, no overrides)
const get = (u) => fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(15000) }).catch((e) => ({ status: 0, headers: new Headers(), err: e.cause?.code || e.message }));
{
  const r = await get(`https://${domain}/`); const body = r.status === 200 ? await r.text() : '';
  add(r.status === 200 && /FindFix/.test(body), `https://${domain}/ → 200 with the site`, r.err || `HTTP ${r.status}, ${body.length} bytes`);
  const h = await get(`http://${domain}/`); add(h.status === 301 && h.headers.get('location') === `https://${domain}/`, `http://${domain}/ → 301 https`, `${h.status} ${h.headers.get('location') ?? ''}`);
  const w = await get(`https://www.${domain}/about?x=1`); add(w.status === 301 && w.headers.get('location') === `https://${domain}/about?x=1`, `https://www.${domain}/ → 301 apex (path + query kept)`, `${w.status} ${w.headers.get('location') ?? ''}`);
  const a = await get(`https://${domain}/api/public/waitlist/config`); add(a.status === 404, 'registration API not exposed (informational profile)', `HTTP ${a.status}`);
}
// 4 — independent networks
async function probe(type, target, locations, options) {
  const c = await fetch('https://api.globalping.io/v1/measurements', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'findfix-public-access-check' }, body: JSON.stringify({ type, target, locations, limit: 12, measurementOptions: options }) }).then((x) => x.json()).catch(() => null);
  if (!c?.id) return null;
  for (let i = 0; i < 40; i++) { await new Promise((s) => setTimeout(s, 1500)); const m = await fetch(`https://api.globalping.io/v1/measurements/${c.id}`).then((x) => x.json()); if (m.status !== 'in-progress') return m.results; }
  return null;
}
const httpOk = (x) => x.result.status === 'finished' && x.result.statusCode === 200 && x.result.tls?.authorized !== false;
const label = (x) => `${x.probe.country} ${x.probe.city || ''} AS${x.probe.asn} ${x.probe.network}`.slice(0, 60);
for (const [name, loc, opt, need] of [
  ['Thailand IPv4', [{ country: 'TH' }], { protocol: 'HTTPS', request: { method: 'GET', path: '/' } }, 1],
  ['Thailand IPv6', [{ country: 'TH' }], { protocol: 'HTTPS', ipVersion: 6, request: { method: 'GET', path: '/' } }, 1],
  ['consumer ISPs worldwide', [{ magic: 'eyeball-network' }], { protocol: 'HTTPS', request: { method: 'GET', path: '/' } }, 0.8],
]) {
  const res = await probe('http', domain, loc, opt);
  if (!res) { add(false, `external probes: ${name}`, 'measurement service unavailable (not a site fault; re-run later)'); continue; }
  const ok = res.filter(httpOk); const bad = res.filter((x) => !httpOk(x));
  add(ok.length / res.length >= need, `external probes: ${name}`, `${ok.length}/${res.length} HTTP 200 with a valid certificate${bad.length ? '; failed: ' + bad.map((x) => `${label(x)} (${x.result.rawOutput?.split('\n')[0]?.slice(0, 50) ?? x.result.status})`).join('; ') : ''}`);
}
{
  const res = await probe('dns', domain, [{ country: 'TH' }], { query: { type: 'A' } });
  if (res) { const ok = res.filter((x) => x.result.statusCodeName === 'NOERROR' && (x.result.answers || []).some((a) => a.type === 'A')); add(ok.length === res.length, 'external probes: Thai ISP resolvers return an A record', `${ok.length}/${res.length}: ` + [...new Set(res.map((x) => x.result.resolver))].join(', ')); }
}
const failed = rows.filter((x) => !x).length;
console.log(failed ? `\nPUBLIC ACCESS: ${failed} FAILED` : `\nPUBLIC ACCESS PASSED: ${domain} reachable through normal public DNS, no overrides`);
process.exit(failed ? 1 : 0);
