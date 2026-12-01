// Pre-registration client logic (pure functions; unit-tested in tests/waitlist.test.mjs).
// Contract: Core App server/acquisition.js @ 1e3b82e. Success is ONLY what the API returns with 2xx.

import { enabledKinds, applicantKinds } from '../config/integration.mjs';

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

/** Field-level validation with Thai messages. Returns {} when valid. */
export function validate(f) {
  const e = {};
  if (!Object.values(KINDS).includes(f.kind)) e.kind = 'เลือกประเภทผู้ลงทะเบียน';
  const name = String(f.name ?? '').trim();
  if (!name) e.name = 'กรอกชื่อหรือชื่อธุรกิจ';
  else if (name.length > 120) e.name = 'ชื่อยาวได้ไม่เกิน 120 ตัวอักษร';
  if (!normalizeContact(f.contact)) e.contact = 'กรอกเบอร์มือถือ (เช่น 081 234 5678) หรืออีเมลที่ถูกต้อง';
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
  return body;
}

/**
 * Interprets an API answer. `kind` tells the page which state to show:
 *   challenge → enter the 6-digit code     registered → new entry (codes shown once)
 *   existing  → contact already registered  closed / notice / fix / code / wait / retry → error states
 */
export function interpret(status, data) {
  if (status === 202 && data?.challenge_id) return { kind: 'challenge', challengeId: data.challenge_id };
  if ((status === 201 || status === 202) && data?.accepted && data.ref_code && data.manage_code) return { kind: 'registered', refCode: data.ref_code, manageCode: data.manage_code };
  if ((status === 201 || status === 202) && data?.accepted) return { kind: 'existing' };
  return { kind: 'error', ...errorInfo(status, data?.error) };
}

const CLOSED = new Set(['COLLECTION_NOT_ACTIVE', 'PRIVACY_NOTICE_NOT_ACTIVE', 'OTP_PROVIDER_NOT_CONFIGURED', 'CONTACT_HASH_KEY_REQUIRED']);
export function errorInfo(status, code) {
  if (CLOSED.has(code)) return { action: 'closed', code, message: 'ขณะนี้ระบบลงทะเบียนล่วงหน้ายังไม่รับข้อมูล ข้อมูลของคุณยังไม่ถูกบันทึก' };
  if (code === 'NOTICE_OUTDATED') return { action: 'notice', code, message: 'ประกาศความเป็นส่วนตัวมีการปรับปรุง กรุณาอ่านฉบับล่าสุดและยืนยันความยินยอมอีกครั้ง' };
  if (code === 'INVALID_CODE') return { action: 'code', code, message: 'รหัสยืนยันไม่ถูกต้องหรือหมดอายุ ตรวจสอบรหัสอีกครั้ง หรือขอรหัสใหม่' };
  if (code === 'CONSENT_REQUIRED') return { action: 'fix', code, message: 'กรุณายอมรับประกาศความเป็นส่วนตัวก่อนลงทะเบียน' };
  if (code === 'INVALID_WAITLIST_ENTRY') return { action: 'fix', code, message: 'ข้อมูลบางช่องไม่ถูกต้อง ตรวจสอบประเภทผู้ลงทะเบียนและช่องทางติดต่ออีกครั้ง' };
  if (status === 429 || code === 'TOO_MANY_REQUESTS') return { action: 'wait', code: code || 'TOO_MANY_REQUESTS', message: 'มีการส่งข้อมูลหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่' };
  return { action: 'retry', code: code || `HTTP_${status || 0}`, message: 'เชื่อมต่อระบบลงทะเบียนไม่สำเร็จ ข้อมูลของคุณยังไม่ถูกบันทึก ลองอีกครั้ง' };
}

export const manageErrorMessage = (status, code) =>
  code === 'NOT_FOUND' ? 'ไม่พบข้อมูลสำหรับรหัสนี้ รหัสอาจไม่ถูกต้อง หรือข้อมูลถูกลบไปแล้ว'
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
    return { status: r.status, data };
  } catch {
    return { status: 0, data: null };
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
