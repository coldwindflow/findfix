// Pre-registration client logic (pure functions; unit-tested in tests/waitlist.test.mjs).
// Contract: Core App server/acquisition.js @ 1e3b82e. Success is ONLY what the API returns with 2xx.

import { enabledKinds, applicantKinds, integration } from '../config/integration.mjs';

/** URL ?type= value → API kind code, for the enabled applicant types only. */
export const KINDS = Object.fromEntries(enabledKinds.map((k) => [k.param, k.code]));
/** API kind code → Thai label (all known types, for showing stored entries). */
export const KIND_LABELS = Object.fromEntries(applicantKinds.map((k) => [k.code, k.label]));
const SOURCE_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'variant'];
const SAFE = /^[A-Za-z0-9_.-]{1,40}$/;

/** Mirrors the API's normalizeContact so the visitor gets the same answer before sending. */
export function normalizeContact(raw) {
  const v = String(raw ?? '').trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && v.length <= 254) return { kind: 'EMAIL', value: v.toLowerCase() };
  if (!/^[+()\d .-]+$/.test(v)) return null;
  let d = v.replace(/\D/g, '');
  if (d.startsWith('66') && d.length >= 11) d = '0' + d.slice(2);
  if (/^0\d{8,9}$/.test(d)) return { kind: 'PHONE', value: d };
  return null;
}

/**
 * What the backend accepts right now (GET config, Core 9ab462f): applicant kinds ∩ kinds the site presents, and the
 * contact kinds the active OTP adapter can verify. Older answers without these fields fall back to the legacy contract.
 */
export function offer(cfg) {
  const kinds = (Array.isArray(cfg?.applicant_kinds) ? cfg.applicant_kinds : integration.waitlist.legacyKinds).filter((k) => Object.values(KINDS).includes(k));
  const contactKinds = (Array.isArray(cfg?.contact_kinds) ? cfg.contact_kinds : integration.waitlist.legacyContactKinds).filter((k) => k === 'EMAIL' || k === 'PHONE');
  return { kinds, contactKinds };
}
export const contactCopy = (contactKinds) =>
  contactKinds.length === 1 && contactKinds[0] === 'EMAIL'
    ? { label: 'อีเมล', hint: 'เราจะส่งรหัสยืนยัน 6 หลักไปที่อีเมลนี้ ตอนนี้ยืนยันได้ทางอีเมลเท่านั้น', type: 'email', autocomplete: 'email', invalid: 'กรอกอีเมลที่ถูกต้อง เช่น name@example.com', phoneRefused: 'ตอนนี้ยืนยันตัวตนได้ทางอีเมลเท่านั้น กรุณากรอกอีเมลแทนเบอร์โทรศัพท์' }
    : contactKinds.length === 1 && contactKinds[0] === 'PHONE'
      ? { label: 'เบอร์มือถือ', hint: 'เราจะส่งรหัสยืนยัน 6 หลักไปที่เบอร์นี้', type: 'tel', autocomplete: 'tel', invalid: 'กรอกเบอร์มือถือที่ถูกต้อง เช่น 081 234 5678', phoneRefused: '' }
      : { label: 'เบอร์มือถือ หรืออีเมล', hint: 'ใช้ช่องทางเดียวที่ติดต่อคุณได้ เราจะส่งรหัสยืนยัน 6 หลักไปที่ช่องทางนี้', type: 'text', autocomplete: 'on', invalid: 'กรอกเบอร์มือถือ (เช่น 081 234 5678) หรืออีเมลที่ถูกต้อง', phoneRefused: '' };

/** Field-level validation with Thai messages. Returns {} when valid. `o` = offer(cfg). */
export function validate(f, o = offer(null)) {
  const e = {};
  if (!o.kinds.includes(f.kind)) e.kind = 'เลือกประเภทผู้ลงทะเบียน';
  const name = String(f.name ?? '').trim();
  if (!name) e.name = 'กรอกชื่อของคุณหรือชื่อธุรกิจ/องค์กร';
  else if (name.length > 120) e.name = 'ชื่อยาวได้ไม่เกิน 120 ตัวอักษร';
  const c = normalizeContact(f.contact), copy = contactCopy(o.contactKinds);
  if (!c) e.contact = copy.invalid;
  else if (!o.contactKinds.includes(c.kind)) e.contact = c.kind === 'PHONE' && copy.phoneRefused ? copy.phoneRefused : copy.invalid;
  for (const k of ['province', 'trade']) {
    const v = String(f[k] ?? '').trim();
    if (v && (v.length < 2 || v.length > 60)) e[k] = 'ความยาว 2–60 ตัวอักษร';
  }
  if (f.consent !== true) e.consent = 'กรุณาอ่านและยอมรับประกาศความเป็นส่วนตัวก่อนลงทะเบียน';
  return e;
}

/** Campaign attribution: only the keys and characters the API accepts. URL wins over stored first touch. */
export function sourceFrom(params, stored = {}) {
  const out = {};
  for (const k of SOURCE_KEYS) {
    const v = params.get(k) ?? stored[k];
    if (typeof v === 'string' && SAFE.test(v)) out[k] = v;
  }
  return out;
}
export const refFrom = (params, stored = {}) => {
  const r = String(params.get('ref') ?? stored.ref ?? '').toUpperCase();
  return /^[A-Z0-9]{8}$/.test(r) ? r : undefined;
};

export function buildPayload(f, cfg, extra = {}) {
  const body = {
    kind: f.kind,
    name: String(f.name).trim(),
    contact: String(f.contact).trim(),
    consent_processing: f.consent === true,
    notice_version: cfg.processing_notice.version,
    website: f.website ?? '', // honeypot: always sent; a person never fills it
    source: extra.source ?? {},
  };
  const province = String(f.province ?? '').trim(); if (province) body.province = province;
  const trade = String(f.trade ?? '').trim(); if (trade) body.trade = trade;
  if (f.marketing === true && cfg.marketing_notice) { body.consent_marketing = true; body.marketing_notice_version = cfg.marketing_notice.version; }
  if (extra.ref) body.ref = extra.ref;
  if (extra.turnstileToken) body.turnstile_token = extra.turnstileToken; // single-use; only on the code request (Core ignores it with challenge_id)
  return body;
}

/**
 * Interprets an API answer. `kind` tells the page which state to show:
 *   challenge → enter the 6-digit code     registered → new entry (codes shown once)
 *   existing  → contact already registered  closed / notice / fix / code / wait / retry → error states
 */
export function interpret(status, data, meta = {}) {
  if (status === 202 && data?.challenge_id) return { kind: 'challenge', challengeId: data.challenge_id };
  if ((status === 201 || status === 202) && data?.accepted && data.ref_code && data.manage_code) return { kind: 'registered', refCode: data.ref_code, manageCode: data.manage_code };
  if ((status === 201 || status === 202) && data?.accepted) return { kind: 'existing' };
  const info = errorInfo(status, data?.error, meta.retryAfter);
  const requestId = typeof data?.request_id === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(data.request_id) ? data.request_id : meta.requestId;
  return { kind: 'error', ...info, requestId, message: requestId && info.action !== 'fix' && info.action !== 'code' ? `${info.message} (รหัสอ้างอิง ${requestId.slice(0, 8)})` : info.message };
}

/** Human wait time from a Retry-After header value in seconds (Core 9ab462f sends it on every 429). */
export const waitText = (s) => { const n = Number(s); if (!Number.isFinite(n) || n <= 0) return 'สักครู่'; return n < 90 ? `${Math.ceil(n)} วินาที` : n < 5400 ? `${Math.ceil(n / 60)} นาที` : `${Math.ceil(n / 3600)} ชั่วโมง`; };

const CLOSED = new Set(['COLLECTION_NOT_ACTIVE', 'PRIVACY_NOTICE_NOT_ACTIVE', 'OTP_PROVIDER_NOT_CONFIGURED', 'CONTACT_HASH_KEY_REQUIRED']);
export function errorInfo(status, code, retryAfter) {
  if (CLOSED.has(code)) return { action: 'closed', code, message: 'ขณะนี้ระบบลงทะเบียนล่วงหน้ายังไม่รับข้อมูล ข้อมูลของคุณยังไม่ถูกบันทึก' };
  if (code === 'NOTICE_OUTDATED') return { action: 'notice', code, message: 'ประกาศความเป็นส่วนตัวมีการปรับปรุง กรุณาอ่านฉบับล่าสุดและยืนยันความยินยอมอีกครั้ง' };
  if (code === 'INVALID_CODE') return { action: 'code', code, message: 'รหัสยืนยันไม่ถูกต้องหรือหมดอายุ ตรวจสอบรหัสอีกครั้ง หรือขอรหัสใหม่' };
  if (code === 'CONSENT_REQUIRED') return { action: 'fix', code, message: 'กรุณายอมรับประกาศความเป็นส่วนตัวก่อนลงทะเบียน' };
  if (code === 'INVALID_WAITLIST_ENTRY') return { action: 'fix', code, message: 'ข้อมูลบางช่องไม่ถูกต้อง ตรวจสอบประเภทผู้ลงทะเบียนและช่องทางติดต่ออีกครั้ง' };
  if (code === 'HUMAN_CHECK_REQUIRED') return { action: 'human', code, message: 'กรุณายืนยันว่าคุณไม่ใช่โปรแกรมอัตโนมัติก่อนขอรหัส ข้อมูลของคุณยังไม่ถูกบันทึก' };
  if (code === 'HUMAN_CHECK_FAILED') return { action: 'human', code, message: 'การยืนยันว่าไม่ใช่โปรแกรมอัตโนมัติไม่ผ่าน กรุณายืนยันอีกครั้ง ข้อมูลของคุณยังไม่ถูกบันทึก' };
  if (code === 'HUMAN_CHECK_EXPIRED') return { action: 'human', code, message: 'การยืนยันหมดอายุแล้ว กรุณายืนยันอีกครั้ง ข้อมูลของคุณยังไม่ถูกบันทึก' };
  if (code === 'HUMAN_CHECK_REPLAYED') return { action: 'human', code, message: 'การยืนยันนี้ถูกใช้ไปแล้ว กรุณายืนยันอีกครั้ง ข้อมูลของคุณยังไม่ถูกบันทึก' };
  if (code === 'HUMAN_CHECK_UNAVAILABLE') return { action: 'retry', code, message: 'ระบบตรวจสอบโปรแกรมอัตโนมัติไม่พร้อมชั่วคราว ข้อมูลของคุณยังไม่ถูกบันทึก ลองอีกครั้งในอีกสักครู่' };
  if (code === 'CONTACT_KIND_NOT_SUPPORTED') return { action: 'fix', code, field: 'contact', message: 'ตอนนี้ยืนยันตัวตนได้ทางอีเมลเท่านั้น กรุณากรอกอีเมลแทนเบอร์โทรศัพท์' };
  if (code === 'OTP_DELIVERY_FAILED') return { action: 'retry', code, message: 'ส่งรหัสยืนยันไม่สำเร็จ ข้อมูลของคุณยังไม่ถูกบันทึก ลองอีกครั้งในอีกสักครู่' };
  if (code === 'OTP_CAPACITY_REACHED') return { action: 'wait', code, message: `วันนี้มีผู้ขอรหัสยืนยันจำนวนมาก ข้อมูลของคุณยังไม่ถูกบันทึก กรุณาลองใหม่ในอีก ${waitText(retryAfter)}` };
  if (status === 429 || code === 'TOO_MANY_REQUESTS') return { action: 'wait', code: code || 'TOO_MANY_REQUESTS', message: `มีการส่งข้อมูลหลายครั้งเกินไป กรุณารอ ${waitText(retryAfter)} แล้วลองใหม่` };
  return { action: 'retry', code: code || `HTTP_${status || 0}`, message: 'เชื่อมต่อระบบลงทะเบียนไม่สำเร็จ ข้อมูลของคุณยังไม่ถูกบันทึก ลองอีกครั้ง' };
}

export const manageErrorMessage = (status, code, retryAfter) =>
  status === 429 ? `มีการส่งคำขอหลายครั้งเกินไป กรุณารอ ${waitText(retryAfter)} แล้วลองใหม่`
  : code === 'NOT_FOUND' ? 'ไม่พบข้อมูลสำหรับรหัสนี้ รหัสอาจไม่ถูกต้อง หรือข้อมูลถูกลบไปแล้ว'
  : code === 'INVALID_REQUEST' ? 'รูปแบบรหัสจัดการข้อมูลไม่ถูกต้อง'
  : code === 'NOTICE_OUTDATED' ? 'ประกาศรับข่าวสารมีการปรับปรุง โหลดหน้านี้ใหม่เพื่ออ่านฉบับล่าสุด'
  : CLOSED.has(code) ? 'ขณะนี้ยังไม่สามารถให้ความยินยอมรับข่าวสารได้'
  : status === 429 ? 'มีการส่งคำขอหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่'
  : 'เชื่อมต่อไม่สำเร็จ คำขอยังไม่ถูกดำเนินการ ลองอีกครั้ง';

/** POST/GET JSON with a timeout. Never throws: network failures come back as status 0. */
export async function api(method, url, body, timeoutMs = 15000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { method, signal: ctl.signal, credentials: 'same-origin', cache: 'no-store', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    let data = null;
    try { data = await r.json(); } catch { /* non-JSON answer is an error below */ }
    return { status: r.status, data, retryAfter: r.headers.get('retry-after'), requestId: r.headers.get('x-request-id') || undefined };
  } catch {
    return { status: 0, data: null, retryAfter: null };
  } finally { clearTimeout(t); }
}

export const ATTR_KEY = 'ff-attribution';
export const maskContact = (c) => {
  const n = normalizeContact(c);
  if (!n) return '';
  if (n.kind === 'PHONE') return n.value.slice(0, 3) + '•••' + n.value.slice(-4);
  const [u, d] = n.value.split('@');
  return u.slice(0, 2) + '•••@' + d;
};
