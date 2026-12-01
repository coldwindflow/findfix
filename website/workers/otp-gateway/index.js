// FindFix e-mail OTP gateway (Cloudflare Worker). The N0 edge (Core server/otp-email.js @ 9ab462f) POSTs the existing
// notification-gateway contract: Authorization: Bearer <key>, Idempotency-Key: <challenge id>,
// JSON {channel:"EMAIL", to, subject, body, reference}; any 2xx = accepted, anything else = OTP_DELIVERY_FAILED (nothing saved).
// This Worker turns that into one provider API call. NOT DEPLOYED and no provider is selected (docs/N0_FOUNDER_APPROVAL_PACKAGE.md D3).
// Hardening: it can send ONLY the exact OTP template to one recipient, so a leaked gateway key cannot be used to send other mail.
// It never logs, stores or echoes the recipient or the code. Secrets (wrangler secret put): GATEWAY_KEY, PROVIDER_KEY.
// Vars: PROVIDER = "brevo" | "resend", FROM_EMAIL (an address on the verified sending domain), FROM_NAME.
export const SUBJECT = 'รหัสยืนยันการลงทะเบียน FindFix';
const BODY_RE = /^รหัสยืนยันของคุณคือ \d{6}\n[^\n]{1,200}\n[^\n]{1,200}$/;
const EMAIL_RE = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

/** Constant-time comparison of two strings (digests compared byte by byte). */
export async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(String(a))), crypto.subtle.digest('SHA-256', enc.encode(String(b)))]);
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let d = 0; for (let i = 0; i < u.length; i++) d |= u[i] ^ v[i];
  return d === 0;
}

export const PROVIDERS = {
  brevo: (env, m, fetchImpl) => fetchImpl('https://api.brevo.com/v3/smtp/email', { method: 'POST', headers: { 'api-key': env.PROVIDER_KEY, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ sender: { name: env.FROM_NAME || 'FindFix', email: env.FROM_EMAIL }, to: [{ email: m.to }], subject: m.subject, textContent: m.body }), signal: AbortSignal.timeout(4000) }),
  resend: (env, m, fetchImpl) => fetchImpl('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${env.PROVIDER_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': m.reference }, body: JSON.stringify({ from: `${env.FROM_NAME || 'FindFix'} <${env.FROM_EMAIL}>`, to: [m.to], subject: m.subject, text: m.body }), signal: AbortSignal.timeout(4000) }),
};

export async function handle(request, env, fetchImpl = fetch) {
  const url = new URL(request.url);
  if (request.method !== 'POST' || url.pathname !== '/send' || url.search) return reply(404, { error: 'NOT_FOUND' });
  if (!env.GATEWAY_KEY || env.GATEWAY_KEY.length < 16 || !env.PROVIDER_KEY || !env.FROM_EMAIL || !PROVIDERS[env.PROVIDER]) return reply(503, { error: 'NOT_CONFIGURED' });
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ') || !(await safeEqual(auth.slice(7), env.GATEWAY_KEY))) return reply(401, { error: 'UNAUTHORIZED' });
  if (Number(request.headers.get('Content-Length') || 0) > 4096) return reply(413, { error: 'PAYLOAD_TOO_LARGE' });
  let m; try { m = JSON.parse(await request.text()); } catch { return reply(400, { error: 'BAD_JSON' }); }
  const idem = request.headers.get('Idempotency-Key');
  if (!m || m.channel !== 'EMAIL' || typeof m.to !== 'string' || m.to.length > 254 || !EMAIL_RE.test(m.to) || m.subject !== SUBJECT || typeof m.body !== 'string' || !BODY_RE.test(m.body) || !UUID_RE.test(m.reference || '') || idem !== m.reference) return reply(400, { error: 'MESSAGE_NOT_ALLOWED' });
  let r;
  try { r = await PROVIDERS[env.PROVIDER](env, m, fetchImpl); } catch { return reply(502, { error: 'PROVIDER_UNAVAILABLE' }); }
  return r.status >= 200 && r.status < 300 ? reply(202, { accepted: true }) : reply(502, { error: 'PROVIDER_REJECTED' });
}
export default { fetch: (request, env) => handle(request, env) };
