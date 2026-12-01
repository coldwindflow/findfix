// Pre-registration end to end against the REAL Core App waitlist API (synthetic database), through the website origin.
// Requires: integrated server (scripts/serve-integrated.mjs) on BASE, synthetic backend (tests/integration/synthetic-backend.cjs),
// and BACKEND_DIR / SYNTH_ENV / OUTBOX env for state switching and reading the synthetic OTP outbox.
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import { randomInt } from 'node:crypto';

const base = process.env.BASE || 'http://127.0.0.1:3002';
const outbox = process.env.OUTBOX;
const shots = new URL('../screenshots/register/', import.meta.url);
mkdirSync(shots, { recursive: true });
const failures = [];
const ok = (c, m) => { if (!c) failures.push(m); else console.log('  ✓ ' + m); };
const setState = (mode) => execFileSync(process.execPath, ['tests/integration/synthetic-backend.cjs', 'state', mode], { stdio: 'inherit' });
const phone = () => '08' + String(randomInt(10_000_000, 99_999_999));
const latestCodeFor = (to) => readFileSync(outbox, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => x.to === to).at(-1)?.code;
const shot = (page, name) => page.screenshot({ path: new URL(name + '.png', shots).pathname.replace(/^\/([A-Za-z]:)/, '$1'), fullPage: true });

const browser = await chromium.launch();
const ctxFor = (w, h, extra = {}) => browser.newContext({ viewport: { width: w, height: h }, locale: 'th-TH', ...extra });
const axe = async (page, label) => { const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze(); ok(r.violations.length === 0, 'axe ' + label + ': ' + (r.violations.map((v) => v.id).join(',') || '0 violations')); };
const visiblePanel = (page) => page.locator('#reg').getAttribute('data-state');

async function fillForm(page, { kind = 'TECHNICIAN', name = 'ช่างทดสอบ สังเคราะห์', contact, province = 'กรุงเทพมหานคร', trade = 'ล้างและซ่อมแอร์', marketing = false } = {}) {
  await page.locator(`input[name="kind"][value="${kind}"]`).check();
  await page.getByLabel('ชื่อ หรือชื่อธุรกิจ').fill(name);
  await page.getByLabel('เบอร์มือถือ หรืออีเมล').fill(contact);
  await page.getByLabel(/จังหวัดที่ให้บริการ/).fill(province);
  await page.getByLabel(/ประเภทงานหลัก/).fill(trade);
  await page.locator('input[name="consent"]').check();
  if (marketing) await page.locator('input[name="marketing"]').check();
}
async function confirmOtp(page, contact, code) {
  await page.locator('[data-panel="otp"]').waitFor({ state: 'visible' });
  await page.getByLabel('รหัสยืนยัน 6 หลัก').fill(code ?? latestCodeFor(contact));
  await page.getByRole('button', { name: 'ยืนยันและลงทะเบียน' }).click();
}
const manage = async (page, code, action) => page.evaluate(async ([c, a]) => { const r = await fetch('/api/public/waitlist/manage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ manage_code: c, action: a }) }); return { status: r.status, data: await r.json() }; }, [code, action]);

try {
  // 1. Collection closed (the real default): honest closed state, no form, nothing sent.
  console.log('closed state');
  setState('closed');
  {
    const ctx = await ctxFor(1280, 900); const page = await ctx.newPage();
    await page.goto(base + '/register');
    await page.locator('[data-panel="closed"]').waitFor({ state: 'visible' });
    ok(await page.locator('#reg-form').isHidden(), 'closed: form is not shown');
    await shot(page, 'desktop-closed');
    await ctx.close();
  }
  setState('open');

  // 2. API unreachable → "not sent" state with a working retry.
  console.log('unavailable + retry');
  {
    const ctx = await ctxFor(1280, 900); const page = await ctx.newPage();
    let block = true;
    await page.route('**/api/public/waitlist/config', (r) => (block ? r.abort() : r.continue()));
    await page.goto(base + '/register');
    await page.locator('[data-panel="unavailable"]').waitFor({ state: 'visible' });
    ok(true, 'unavailable: shown when the API cannot be reached');
    block = false;
    await page.getByRole('button', { name: 'ลองอีกครั้ง' }).click();
    await page.locator('#reg-form').waitFor({ state: 'visible' });
    ok(true, 'unavailable: retry loads the form');
    await ctx.close();
  }

  // 3. Happy path (desktop, founding campaign + UTM attribution), wrong code first.
  console.log('register: technician via founding campaign');
  const c1 = phone();
  let manage1, ref1;
  {
    const ctx = await ctxFor(1440, 900); const page = await ctx.newPage();
    await page.goto(base + '/founding?utm_source=facebook&utm_medium=social&utm_campaign=prelaunch');
    await page.getByRole('link', { name: 'ลงทะเบียนในฐานะช่าง' }).first().click();
    await page.locator('#reg-form').waitFor({ state: 'visible' });
    ok(await page.locator('input[value="TECHNICIAN"]').isChecked(), 'type=technician preselects the applicant type');
    ok(await page.locator('[data-variant]').isVisible(), 'founding variant is shown');
    ok((await page.locator('[data-notice="processing"]').textContent()).includes('ข้อความสังเคราะห์'), 'privacy notice text comes from the API');
    await page.getByRole('button', { name: /ส่งรหัสยืนยัน/ }).click();
    ok((await page.locator('[data-err]:visible').count()) >= 3, 'empty submit shows field errors and sends nothing');
    await shot(page, 'desktop-validation');
    await axe(page, 'form with errors');
    await fillForm(page, { contact: c1, marketing: true });
    let posts = 0; page.on('request', (r) => r.method() === 'POST' && posts++);
    await page.getByRole('button', { name: /ส่งรหัสยืนยัน/ }).click();
    await page.locator('[data-panel="otp"]').waitFor({ state: 'visible' });
    await shot(page, 'desktop-otp');
    await axe(page, 'code step');
    ok(posts === 1, 'one request creates one challenge');
    await confirmOtp(page, c1, '000000');
    await page.locator('[data-otp-error]').waitFor({ state: 'visible' });
    ok((await visiblePanel(page)) === 'otp', 'wrong code: stays on the code step with an error, no success');
    await confirmOtp(page, c1);
    await page.locator('[data-panel="done"]').waitFor({ state: 'visible' });
    ref1 = (await page.locator('[data-ref]').textContent()).trim();
    manage1 = (await page.locator('[data-manage]').textContent()).trim();
    ok(/^[A-Z0-9]{8}$/.test(ref1) && manage1.length >= 20, 'success shows the real ref and manage codes from the API');
    ok((await page.locator('[data-ref-link]').textContent()).endsWith('/register?ref=' + ref1), 'referral link uses the real ref code');
    await shot(page, 'desktop-done');
    await axe(page, 'success');
    const ex = await manage(page, manage1, 'export');
    ok(ex.status === 200 && ex.data.entry.kind === 'TECHNICIAN' && ex.data.entry.province === 'กรุงเทพมหานคร', 'stored entry matches the form');
    ok(ex.data.entry.source.utm_source === 'facebook' && ex.data.entry.source.utm_campaign === 'prelaunch' && ex.data.entry.source.variant === 'founding-1000', 'UTM + campaign variant attribution stored');
    ok(ex.data.marketing_consent === true, 'separate marketing consent recorded');
    await ctx.close();
  }

  // 4. Duplicate contact: OTP proof, then "already registered" — no second record.
  console.log('duplicate');
  {
    const ctx = await ctxFor(1280, 900); const page = await ctx.newPage();
    await page.goto(base + '/register?type=business');
    await page.locator('#reg-form').waitFor({ state: 'visible' });
    await fillForm(page, { kind: 'BUSINESS', name: 'ร้านสังเคราะห์', contact: c1.replace(/^0/, '+66 ') });
    await page.getByRole('button', { name: /ส่งรหัสยืนยัน/ }).click();
    await confirmOtp(page, c1);
    await page.locator('[data-panel="existing"]').waitFor({ state: 'visible' });
    ok(true, 'duplicate (same number, +66 format) → existing-entry state');
    const ex = await manage(page, manage1, 'export');
    ok(ex.data.entry.kind === 'TECHNICIAN' && ex.data.entry.name === 'ช่างทดสอบ สังเคราะห์', 'original entry unchanged, original manage code still valid');
    await ctx.close();
  }

  // 5. Mobile, business applicant, referral from the first registrant, no marketing consent.
  console.log('mobile + referral');
  const c2 = phone();
  let manage2;
  {
    const ctx = await ctxFor(390, 844, { isMobile: true, hasTouch: true }); const page = await ctx.newPage();
    await page.goto(base + '/register?type=business&ref=' + ref1);
    await page.locator('#reg-form').waitFor({ state: 'visible' });
    await shot(page, 'mobile-form');
    await fillForm(page, { kind: 'BUSINESS', name: 'บริษัท สังเคราะห์ เซอร์วิส', contact: c2, trade: 'ไฟฟ้า' });
    await page.getByRole('button', { name: /ส่งรหัสยืนยัน/ }).click();
    await shot(page, 'mobile-otp');
    await confirmOtp(page, c2);
    await page.locator('[data-panel="done"]').waitFor({ state: 'visible' });
    manage2 = (await page.locator('[data-manage]').textContent()).trim();
    await shot(page, 'mobile-done');
    const o = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    ok(o <= 0, 'mobile: no horizontal overflow on the success state');
    const ex1 = await manage(page, manage1, 'export');
    ok(ex1.data.referrals_made === 1, 'referral attributed to the first registrant');
    const ex2 = await manage(page, manage2, 'export');
    ok(ex2.data.marketing_consent === false, 'marketing consent stays off unless ticked');
    await ctx.close();
  }

  // 6. Network failure on submit: clear "not saved" message, form keeps its data, no success.
  console.log('submit failure');
  {
    const ctx = await ctxFor(1280, 900); const page = await ctx.newPage();
    await page.goto(base + '/register');
    await page.locator('#reg-form').waitFor({ state: 'visible' });
    const c3 = phone();
    await fillForm(page, { contact: c3 });
    await page.route('**/api/public/waitlist', (r) => r.abort());
    await page.getByRole('button', { name: /ส่งรหัสยืนยัน/ }).click();
    await page.locator('[data-error-summary]').waitFor({ state: 'visible' });
    ok((await page.locator('[data-error-summary]').textContent()).includes('ยังไม่ถูกบันทึก'), 'network failure says the data was not saved');
    ok((await visiblePanel(page)) === 'form' && (await page.getByLabel('เบอร์มือถือ หรืออีเมล').inputValue()) === c3, 'form keeps the data for retry');
    await shot(page, 'desktop-network-error');
    await ctx.close();
  }

  // 7. Privacy notice changed after the page loaded → re-consent required, nothing stored.
  console.log('notice outdated');
  {
    const ctx = await ctxFor(1280, 900); const page = await ctx.newPage();
    await page.goto(base + '/register');
    await page.locator('#reg-form').waitFor({ state: 'visible' });
    await fillForm(page, { contact: phone() });
    setState('bump');
    await page.getByRole('button', { name: /ส่งรหัสยืนยัน/ }).click();
    await page.locator('[data-error-summary]').waitFor({ state: 'visible' });
    ok((await page.locator('[data-error-summary]').textContent()).includes('ประกาศความเป็นส่วนตัวมีการปรับปรุง'), 'NOTICE_OUTDATED → asks to re-read and consent again');
    ok(!(await page.locator('input[name="consent"]').isChecked()), 'consent box is cleared for the new notice');
    await ctx.close();
  }

  // 8. Data-subject rights through the manage page UI.
  console.log('manage page');
  {
    const ctx = await ctxFor(1280, 900); const page = await ctx.newPage();
    await page.goto(base + '/register/manage');
    await page.getByLabel('รหัสจัดการข้อมูล').fill(manage1);
    await page.getByRole('button', { name: 'ดูและดาวน์โหลดข้อมูลของฉัน' }).click();
    await page.locator('[data-export]').waitFor({ state: 'visible' });
    ok((await page.locator('[data-export-list]').textContent()).includes('ช่างอิสระ'), 'export shows the stored entry');
    await shot(page, 'desktop-manage-export');
    await axe(page, 'manage export');
    await page.getByRole('button', { name: 'ถอนความยินยอมรับข่าวสาร' }).click();
    await page.locator('[data-result]').filter({ hasText: 'ถอนความยินยอมรับข่าวสารแล้ว' }).waitFor();
    ok((await manage(page, manage1, 'export')).data.marketing_consent === false, 'marketing consent withdrawn in the API');
    ok(await page.getByRole('button', { name: 'ลบข้อมูลของฉัน' }).isDisabled(), 'delete needs explicit confirmation');
    await page.locator('input[name="confirm_delete"]').check();
    await page.getByRole('button', { name: 'ลบข้อมูลของฉัน' }).click();
    await page.locator('[data-result]').filter({ hasText: 'ลบข้อมูลการลงทะเบียนของคุณแล้ว' }).waitFor();
    ok((await manage(page, manage1, 'export')).status === 404, 'deleted: the manage code no longer finds data');
    await page.getByLabel('รหัสจัดการข้อมูล').fill('x'.repeat(30));
    await page.getByRole('button', { name: 'ดูและดาวน์โหลดข้อมูลของฉัน' }).click();
    await page.locator('[data-result]').filter({ hasText: 'ไม่พบข้อมูล' }).waitFor();
    ok(true, 'unknown code → not-found message');
    await ctx.close();
  }

  // 9. N0 exposure: only the allowlisted public routes answer through the website origin.
  console.log('exposure (Phase G)');
  {
    const ctx = await ctxFor(1280, 900); const page = await ctx.newPage();
    await page.goto(base + '/');
    const probe = await page.evaluate(async () => {
      const paths = ['/api/platform/waitlist', '/api/platform/acquisition/analytics', '/api/platform/login', '/api/tenants', '/api/customers', '/api/jobs', '/api/finance/documents', '/api/marketplace/requests', '/api/subscription', '/api/public/providers', '/api/public/founding', '/app.html', '/platform.html', '/join.html', '/api/health'];
      const out = {};
      for (const p of paths) out[p] = (await fetch(p)).status;
      return out;
    });
    ok(Object.values(probe).every((s) => s === 404), 'no tenant CRM / admin / marketplace / payment / app routes reachable: ' + JSON.stringify(probe));
    const hp = await page.evaluate(async () => { const r = await fetch('/api/public/waitlist', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ website: 'bot', kind: 'TECHNICIAN', name: 'bot', contact: '0899999999' }) }); return { s: r.status, d: await r.json() }; });
    ok(hp.s === 202 && !hp.d.challenge_id && !hp.d.manage_code, 'honeypot: bot gets a neutral answer, nothing stored');
    await ctx.close();
  }
} finally {
  await browser.close();
  try { setState('closed'); } catch { /* best effort: leave collection off */ }
}
if (failures.length) { console.error('\nREGISTRATION TESTS FAILED:\n- ' + failures.join('\n- ')); process.exit(1); }
console.log('\nREGISTRATION TESTS PASSED (real Core App waitlist API, synthetic database)');
