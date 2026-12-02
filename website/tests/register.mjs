// Pre-registration end to end against the REAL N0 Core edge (FINDFIX-N0-CORE-001 @ 9ab462f, server/n0-main.js, unmodified)
// with the real e-mail OTP adapter pointed at a loopback gateway stub (tests/integration/otp-gateway-stub.cjs), synthetic database,
// through the website origin. Env: BASE, BACKEND_DIR (extracted Core), SYNTH_ENV (n0 env file), OUTBOX (stub outbox file).
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { randomInt } from 'node:crypto';

const base = process.env.BASE || 'http://127.0.0.1:3002';
const outbox = process.env.OUTBOX;
const coreCommit = (() => { try { return readFileSync(process.env.BACKEND_DIR + '/COMMIT', 'utf8').trim(); } catch { return 'unknown'; } })();
const shots = new URL('../screenshots/register/', import.meta.url);
mkdirSync(shots, { recursive: true });
const failures = [];
const ok = (c, m) => { if (!c) failures.push(m); else console.log('  ✓ ' + m); };
const setState = (mode) => execFileSync(process.execPath, ['tests/integration/synthetic-backend.cjs', 'state', mode], { stdio: 'inherit' });
const phone = () => '08' + String(randomInt(10_000_000, 99_999_999));
const email = (p = 'n0') => `${p}-${randomInt(1e9, 9e9)}@example.test`; // reserved test domain; nothing is sent (loopback stub)
const latestCodeFor = (to) => { try { return readFileSync(outbox, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.to === to.trim().toLowerCase()).at(-1)?.code; } catch { return undefined; } };
const gatewayFails = (on) => { const f = outbox + '.fail'; if (on) writeFileSync(f, 'synthetic'); else rmSync(f, { force: true }); };
const apiPost = (page, path, body) => page.evaluate(async ([p, b]) => { const r = await fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, retryAfter: r.headers.get('retry-after'), data: await r.json() }; }, [path, body]);
const shot = (page, name) => page.screenshot({ path: new URL(name + '.png', shots).pathname.replace(/^\/([A-Za-z]:)/, '$1'), fullPage: true });

const browser = await chromium.launch();
// Synthetic Turnstile widget served in place of challenges.cloudflare.com (only used when the build carries a site key). It renders a button that
// yields the token in window.__nextTurnstileToken (or a fresh synthetic-pass-* token); the REAL origin then verifies it against the synthetic siteverify.
const TURNSTILE_STUB = "window.turnstile={render(sel,o){const el=document.querySelector(sel);const b=document.createElement('button');b.type='button';b.dataset.tsSynthetic='';b.textContent='ยืนยันตัวตน (synthetic)';b.onclick=()=>{const t=window.__nextTurnstileToken||('synthetic-pass-'+Math.random().toString(36).slice(2)+Date.now());window.__nextTurnstileToken=null;b.textContent='ยืนยันแล้ว (synthetic)';o.callback(t);};el.append(b);return 'w1';},reset(){const b=document.querySelector('[data-ts-synthetic]');if(b)b.textContent='ยืนยันตัวตน (synthetic)';},getResponse(){return null;}};";
const ctxFor = async (w, h, extra = {}) => { const c = await browser.newContext({ viewport: { width: w, height: h }, locale: 'th-TH', ...extra }); await c.route('https://challenges.cloudflare.com/**', (r) => r.fulfill({ contentType: 'text/javascript', body: TURNSTILE_STUB })); return c; };
const humanOn = async (page) => (await page.locator('[data-turnstile]').count()) > 0;
const human = async (page, token) => { if (!(await humanOn(page))) return; if (token) await page.evaluate((x) => { window.__nextTurnstileToken = x; }, token); const b = page.locator('[data-ts-synthetic]'); await b.waitFor(); await b.click(); };
const submit = async (page, token) => { await human(page, token); await page.getByRole('button', { name: /ส่งรหัสยืนยัน/ }).click(); };
const passToken = () => 'synthetic-pass-' + randomInt(1e9, 9e9) + Date.now();
const axe = async (page, label) => { const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze(); ok(r.violations.length === 0, 'axe ' + label + ': ' + (r.violations.map((v) => v.id).join(',') || '0 violations')); };
const visiblePanel = (page) => page.locator('#reg').getAttribute('data-state');

async function fillForm(page, { kind = 'TECHNICIAN', name = 'ช่างทดสอบ สังเคราะห์', contact, province = 'กรุงเทพมหานคร', trade = 'ล้างและซ่อมแอร์', marketing = false } = {}) {
  await page.locator(`input[name="kind"][value="${kind}"]`).check();
  await page.locator('#f-name').fill(name);
  await page.locator('#f-contact').fill(contact);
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
  const c1 = email('tech');
  let manage1, ref1;
  {
    const ctx = await ctxFor(1440, 900); const page = await ctx.newPage();
    await page.goto(base + '/founding?utm_source=facebook&utm_medium=social&utm_campaign=prelaunch');
    await page.locator('a[href^="/register?type=technician"]').first().click(); // label follows the registration gate; the destination does not
    await page.locator('#reg-form').waitFor({ state: 'visible' });
    ok(await page.locator('input[value="TECHNICIAN"]').isChecked(), 'type=technician preselects the applicant type');
    ok(await page.locator('[data-variant]').isVisible(), 'founding variant is shown');
    ok((await page.locator('[data-notice="processing"]').textContent()).includes('ข้อความสังเคราะห์'), 'privacy notice text comes from the API');
    await submit(page);
    ok((await page.locator('[data-err]:visible').count()) >= 3, 'empty submit shows field errors and sends nothing');
    await shot(page, 'desktop-validation');
    await axe(page, 'form with errors');
    await fillForm(page, { contact: c1, marketing: true });
    let posts = 0; page.on('request', (r) => r.method() === 'POST' && posts++);
    await submit(page);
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
    await fillForm(page, { kind: 'BUSINESS', name: 'ร้านสังเคราะห์', contact: '  ' + c1.toUpperCase() + ' ' });
    // Core 60227ec: a second code request for the same contact within N0_OTP_CONTACT_GAP_SECONDS (default 30 s) → 429 + Retry-After.
    const first = page.waitForResponse((r) => r.url().endsWith('/api/public/waitlist') && r.request().method() === 'POST');
    await submit(page);
    const resp = await first;
    if (resp.status() === 429) {
      const wait = Number(resp.headers()['retry-after'] || 0);
      await page.locator('[data-error-summary]').filter({ hasText: 'กรุณารอ' }).waitFor();
      ok(wait > 0 && wait <= 60 && /กรุณารอ \d+ วินาที/.test(await page.locator('[data-error-summary]').textContent()) && (await visiblePanel(page)) === 'form', `per-contact cool-down: 429 with Retry-After ${wait}s, the form states the wait and keeps the data`);
      await page.waitForTimeout((wait + 1) * 1000);
      await submit(page);
    }
    await confirmOtp(page, c1);
    await page.locator('[data-panel="existing"]').waitFor({ state: 'visible' });
    ok(true, 'duplicate (same e-mail, other case and spaces) → existing-entry state');
    const ex = await manage(page, manage1, 'export');
    ok(ex.data.entry.kind === 'TECHNICIAN' && ex.data.entry.name === 'ช่างทดสอบ สังเคราะห์', 'original entry unchanged, original manage code still valid');
    await ctx.close();
  }

  // 5. Mobile, business applicant, referral from the first registrant, no marketing consent.
  console.log('mobile + referral');
  const c2 = email('biz');
  let manage2;
  {
    const ctx = await ctxFor(390, 844, { isMobile: true, hasTouch: true }); const page = await ctx.newPage();
    await page.goto(base + '/register?type=business&ref=' + ref1);
    await page.locator('#reg-form').waitFor({ state: 'visible' });
    await shot(page, 'mobile-form');
    await fillForm(page, { kind: 'BUSINESS', name: 'บริษัท สังเคราะห์ เซอร์วิส', contact: c2, trade: 'ไฟฟ้า' });
    await submit(page);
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
    const c3 = email('net');
    await fillForm(page, { contact: c3 });
    await page.route('**/api/public/waitlist', (r) => r.abort());
    await submit(page);
    await page.locator('[data-error-summary]').waitFor({ state: 'visible' });
    ok((await page.locator('[data-error-summary]').textContent()).includes('ยังไม่ถูกบันทึก'), 'network failure says the data was not saved');
    ok((await visiblePanel(page)) === 'form' && (await page.locator('#f-contact').inputValue()) === c3, 'form keeps the data for retry');
    await shot(page, 'desktop-network-error');
    await ctx.close();
  }

  // 7. Privacy notice changed after the page loaded → re-consent required, nothing stored.
  console.log('notice outdated');
  {
    const ctx = await ctxFor(1280, 900); const page = await ctx.newPage();
    await page.goto(base + '/register');
    await page.locator('#reg-form').waitFor({ state: 'visible' });
    await fillForm(page, { contact: email('bump') });
    setState('bump');
    await submit(page);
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

  // N1. All four applicant types from the backend config; e-mail only contact (Core e-mail OTP adapter).
  console.log('N0: applicant kinds + e-mail only');
  setState('open');
  {
    const ctx = await ctxFor(390, 844, { isMobile: true, hasTouch: true }); const page = await ctx.newPage();
    await page.goto(base + '/register');
    await page.locator('#reg-form').waitFor({ state: 'visible' });
    const cfg = await page.evaluate(async () => (await fetch('/api/public/waitlist/config')).json());
    ok(JSON.stringify(cfg.applicant_kinds) === '["TECHNICIAN","BUSINESS","CORPORATE_CUSTOMER","CONSUMER"]' && JSON.stringify(cfg.contact_kinds) === '["EMAIL"]', `config: 4 applicant kinds, contact_kinds ["EMAIL"] (Core ${coreCommit})`);
    const shown = await page.locator('input[name="kind"]:visible').evaluateAll((l) => l.map((i) => i.value));
    ok(JSON.stringify(shown) === JSON.stringify(cfg.applicant_kinds), 'form offers exactly the kinds the backend lists: ' + shown.join(','));
    ok((await page.locator('#f-contact').getAttribute('type')) === 'email' && (await page.locator('[data-contact-label]').textContent()) === 'อีเมล', 'contact field is e-mail only');
    await fillForm(page, { kind: 'CONSUMER', name: 'คุณสังเคราะห์', contact: phone() });
    await submit(page);
    ok((await page.locator('#err-contact').textContent()).includes('อีเมลเท่านั้น'), 'phone number refused in the form with an e-mail-only explanation');
    const direct = await apiPost(page, '/api/public/waitlist', { kind: 'CONSUMER', name: 'x', contact: phone(), consent_processing: true, notice_version: cfg.processing_notice.version, website: '', turnstile_token: passToken() });
    ok(direct.status === 400 && direct.data.error === 'CONTACT_KIND_NOT_SUPPORTED' && /^[0-9a-f-]{36}$/.test(direct.data.request_id), 'API: phone → 400 CONTACT_KIND_NOT_SUPPORTED with request_id');
    await shot(page, 'mobile-email-only');
    for (const [kind, name, label] of [['CORPORATE_CUSTOMER', 'บริษัท อาคารสังเคราะห์ จำกัด', 'ชื่อองค์กร'], ['CONSUMER', 'คุณสังเคราะห์', 'ชื่อหรือชื่อเล่น']]) {
      await page.goto(base + '/register?type=' + (kind === 'CONSUMER' ? 'customer' : 'corporate'));
      await page.locator('#reg-form').waitFor({ state: 'visible' });
      ok(await page.locator(`input[value="${kind}"]`).isChecked(), `${kind}: preselected from ?type=`);
      ok((await page.locator('label[for="f-name"]').textContent()) === label, `${kind}: name label "${label}"`);
      const c = email(kind.toLowerCase());
      await fillForm(page, { kind, name, contact: c, trade: 'ซ่อมบำรุงทั่วไป' });
      await submit(page);
      await confirmOtp(page, c);
      await page.locator('[data-panel="done"]').waitFor({ state: 'visible' });
      const mc = (await page.locator('[data-manage]').textContent()).trim();
      const ex = await manage(page, mc, 'export');
      ok(ex.status === 200 && ex.data.entry.kind === kind && ex.data.entry.name === name, `${kind}: registered and stored with the right kind`);
      if (kind === 'CORPORATE_CUSTOMER') await shot(page, 'mobile-done-corporate');
    }
    await ctx.close();
  }

  // N1b. Full data-subject lifecycle for EVERY applicant kind (synthetic data): OTP → consent → export → withdraw → re-grant → delete.
  console.log('N0: lifecycle per applicant kind');
  setState('open');
  {
    const ctx = await ctxFor(1280, 900); const page = await ctx.newPage();
    await page.goto(base + '/register');
    await page.locator('#reg-form').waitFor({ state: 'visible' });
    const cfg = await page.evaluate(async () => (await fetch('/api/public/waitlist/config')).json());
    ok(await page.locator('[data-marketing]').isVisible(), 'separate optional marketing consent is offered when a marketing notice is active');
    for (const kind of cfg.applicant_kinds) {
      await page.goto(base + '/register'); await page.locator('#reg-form').waitFor({ state: 'visible' });
      const c = email('life-' + kind.toLowerCase().slice(0, 4));
      await fillForm(page, { kind, name: 'สังเคราะห์ ' + kind, contact: c, marketing: true });
      await submit(page);
      await confirmOtp(page, c);
      await page.locator('[data-panel="done"]').waitFor({ state: 'visible' });
      const mc = (await page.locator('[data-manage]').textContent()).trim();
      let ex = await manage(page, mc, 'export');
      ok(ex.status === 200 && ex.data.entry.kind === kind && ex.data.marketing_consent === true, kind + ': registered with the separate marketing consent recorded');
      ok((await manage(page, mc, 'withdraw_marketing')).status === 200 && (await manage(page, mc, 'export')).data.marketing_consent === false, kind + ': marketing consent withdrawn');
      const re = await page.evaluate(async ([code, v]) => { const r = await fetch('/api/public/waitlist/manage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ manage_code: code, action: 'grant_marketing', notice_version: v }) }); return r.status; }, [mc, cfg.marketing_notice.version]);
      ok(re === 200 && (await manage(page, mc, 'export')).data.marketing_consent === true, kind + ': marketing consent re-granted against the current notice');
      ok((await manage(page, mc, 'delete')).status === 200 && (await manage(page, mc, 'export')).status === 404, kind + ': deleted — the manage code no longer finds data');
    }
    await ctx.close();
  }

  // N2. OTP delivery failure (gateway answers 502): nothing saved, request id shown, retry works.
  console.log('N0: OTP delivery failure');
  {
    const ctx = await ctxFor(1280, 900); const page = await ctx.newPage();
    await page.goto(base + '/register');
    await page.locator('#reg-form').waitFor({ state: 'visible' });
    const c = email('fail');
    await fillForm(page, { contact: c });
    gatewayFails(true);
    await submit(page);
    await page.locator('[data-error-summary]').filter({ hasText: 'ส่งรหัสยืนยันไม่สำเร็จ' }).waitFor();
    const msg = await page.locator('[data-error-summary]').textContent();
    ok(msg.includes('ยังไม่ถูกบันทึก') && /รหัสอ้างอิง [0-9a-f]{8}/.test(msg), 'OTP_DELIVERY_FAILED: "not saved" + request reference: ' + msg);
    ok((await visiblePanel(page)) === 'form' && !latestCodeFor(c), 'no code step and no code delivered');
    await shot(page, 'desktop-otp-delivery-failed');
    gatewayFails(false);
    await submit(page);
    await page.locator('[data-panel="otp"]').waitFor({ state: 'visible' });
    ok(Boolean(latestCodeFor(c)), 'retry after the gateway recovers sends a code');

    // N3. Kill switch while a challenge is open: the owner switch closes collection and deletes challenges.
    console.log('N0: kill switch');
    setState('closed');
    await confirmOtp(page, c);
    await page.locator('[data-panel="closed"]').waitFor({ state: 'visible' });
    ok(true, 'kill switch: a correct code after the switch is turned off shows the closed state, not success');
    await ctx.close();
    setState('open');
  }

  // N4. Rate limit: 429 with Retry-After; the page tells the visitor how long to wait.
  console.log('N0: Retry-After');
  {
    const ctx = await ctxFor(1280, 900); const page = await ctx.newPage();
    await page.goto(base + '/register');
    await page.locator('#reg-form').waitFor({ state: 'visible' });
    const v = (await page.evaluate(async () => (await fetch('/api/public/waitlist/config')).json())).processing_notice.version;
    let last;
    for (let i = 0; i < 25 && last?.status !== 429; i++) last = await apiPost(page, '/api/public/waitlist', { kind: 'TECHNICIAN', name: 'x', contact: email('rl'), consent_processing: true, notice_version: v, website: '', turnstile_token: passToken() });
    ok(last.status === 429 && Number(last.retryAfter) > 0 && last.data.request_id, `429 TOO_MANY_REQUESTS with Retry-After ${last.retryAfter}s and request_id (per-IP limit)`);
    await fillForm(page, { contact: email('rl-ui') });
    await submit(page);
    await page.locator('[data-error-summary]').filter({ hasText: 'กรุณารอ' }).waitFor();
    ok(/กรุณารอ \d+ (วินาที|นาที|ชั่วโมง)/.test(await page.locator('[data-error-summary]').textContent()), 'UI states the wait time from Retry-After');
    await shot(page, 'desktop-rate-limited');
    await ctx.close();
    setState('open'); // clears synthetic counters
  }

  // N7. Human check before OTP (Core c01defd §12) — only when the build has a Turnstile site key and the origin a synthetic siteverify.
  if (process.env.TURNSTILE_SYNTHETIC === '1') {
    console.log('N0: Turnstile before OTP');
    setState('open');
    const ctx = await ctxFor(1280, 900); const page = await ctx.newPage();
    await page.goto(base + '/register'); await page.locator('#reg-form').waitFor({ state: 'visible' });
    ok(await humanOn(page), 'Turnstile widget is shown with the form (loaded only after the backend reported "open")');
    let posts = 0; page.on('request', (r) => r.method() === 'POST' && posts++);
    const c0 = email('ts-none'); await fillForm(page, { contact: c0 });
    await page.getByRole('button', { name: /ส่งรหัสยืนยัน/ }).click();
    ok((await page.locator('#err-human').textContent()).includes('ยืนยันว่าคุณไม่ใช่โปรแกรมอัตโนมัติ') && posts === 0, 'without the human check nothing is sent');
    for (const [prefix, code, text] of [['synthetic-fail-', 'HUMAN_CHECK_FAILED', 'ไม่ผ่าน'], ['synthetic-expired-', 'HUMAN_CHECK_EXPIRED', 'หมดอายุ'], ['synthetic-host-', 'HUMAN_CHECK_FAILED', 'ไม่ผ่าน']]) {
      const c = email('ts-' + prefix.split('-')[1]);
      await page.locator('#f-contact').fill(c);
      const resp = page.waitForResponse((r) => r.url().endsWith('/api/public/waitlist') && r.request().method() === 'POST');
      await submit(page, prefix + randomInt(1e9, 9e9));
      const r = await resp; const body = await r.json();
      await page.locator('#err-human').filter({ hasText: text }).waitFor();
      ok(r.status() === 403 && body.error === code && !latestCodeFor(c) && (await visiblePanel(page)) === 'form', `${prefix}* → 403 ${code}, message shown, no code sent, form kept`);
    }
    {
      const c = email('ts-down'); await page.locator('#f-contact').fill(c);
      const resp = page.waitForResponse((r) => r.url().endsWith('/api/public/waitlist') && r.request().method() === 'POST');
      await submit(page, 'synthetic-down-' + randomInt(1e9, 9e9));
      const r = await resp;
      await page.locator('[data-error-summary]').filter({ hasText: 'ไม่พร้อมชั่วคราว' }).waitFor();
      ok(r.status() === 503 && (await r.json()).error === 'HUMAN_CHECK_UNAVAILABLE' && !latestCodeFor(c), 'verification service down → 503 HUMAN_CHECK_UNAVAILABLE (fail closed), no code sent');
      await shot(page, 'desktop-human-check-unavailable');
    }
    const v = (await page.evaluate(async () => (await fetch('/api/public/waitlist/config')).json())).processing_notice.version;
    const base0 = { kind: 'TECHNICIAN', name: 'x', consent_processing: true, notice_version: v, website: '' };
    const none = await apiPost(page, '/api/public/waitlist', { ...base0, contact: email('ts-missing') });
    ok(none.status === 403 && none.data.error === 'HUMAN_CHECK_REQUIRED', 'API without a token → 403 HUMAN_CHECK_REQUIRED');
    const tok = passToken();
    const first = await apiPost(page, '/api/public/waitlist', { ...base0, contact: email('ts-replay-a'), turnstile_token: tok });
    const again = await apiPost(page, '/api/public/waitlist', { ...base0, contact: email('ts-replay-b'), turnstile_token: tok });
    ok(first.status === 202 && again.status === 403 && again.data.error === 'HUMAN_CHECK_REPLAYED', 'a token works once; reuse → 403 HUMAN_CHECK_REPLAYED');
    await ctx.close();
    setState('open');
  } else console.log('N0: Turnstile section skipped (TURNSTILE_SYNTHETIC not set)');

  // N8. Trusted ingress (Core c01defd §12): the origin accepts only requests signed by the edge.
  if (process.env.FINDFIX_EDGE_KEY && process.env.N0_ORIGIN) {
    console.log('N0: signed trusted ingress');
    const { createHmac } = await import('node:crypto');
    const http = await import('node:http');
    const key = process.env.FINDFIX_EDGE_KEY, origin = new URL(process.env.N0_ORIGIN), site = new URL(base);
    const sig = (ts, m, p, ip) => createHmac('sha256', Buffer.from(key, 'hex')).update(`${ts}|${m}|${p}|${ip}`).digest('hex');
    const raw = (path, headers) => new Promise((resolve) => { const q = http.request({ host: origin.hostname, port: origin.port, path, method: 'GET', headers: { host: site.host, accept: 'application/json', ...headers } }, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { let j = {}; try { j = JSON.parse(b); } catch {} resolve({ status: r.statusCode, data: j }); }); }); q.on('error', () => resolve({ status: 0, data: {} })); q.end(); });
    const P = '/api/public/waitlist/config', now = () => String(Math.floor(Date.now() / 1000));
    const unsigned = await raw(P, {});
    ok(unsigned.status === 401 && unsigned.data.error === 'EDGE_AUTH_REQUIRED', 'origin direct, unsigned → 401 EDGE_AUTH_REQUIRED');
    const forged = await raw(P, { 'x-forwarded-for': '198.51.100.1', 'cf-connecting-ip': '198.51.100.1', 'x-findfix-client-ip': '198.51.100.1' });
    ok(forged.status === 401, 'origin direct with forged X-Forwarded-For / CF-Connecting-IP / X-FindFix-Client-IP → 401');
    const t0 = now();
    ok((await raw(P, { 'x-findfix-client-ip': '198.51.100.7', 'x-findfix-edge-ts': t0, 'x-findfix-edge-sig': sig(t0, 'GET', P, '198.51.100.7') })).status === 200, 'origin direct with a correct edge signature → 200 (website formula = Core formula)');
    const old = String(Math.floor(Date.now() / 1000) - 120);
    ok((await raw(P, { 'x-findfix-client-ip': '198.51.100.7', 'x-findfix-edge-ts': old, 'x-findfix-edge-sig': sig(old, 'GET', P, '198.51.100.7') })).status === 401, 'signature older than 60 s → 401');
    ok((await raw(P, { 'x-findfix-client-ip': '198.51.100.8', 'x-findfix-edge-ts': t0, 'x-findfix-edge-sig': sig(t0, 'GET', P, '198.51.100.7') })).status === 401, 'address not the one signed → 401');
    ok((await raw(P, { 'x-findfix-client-ip': '198.51.100.7', 'x-findfix-edge-ts': t0, 'x-findfix-edge-sig': sig(t0, 'GET', '/api/public/waitlist/manage', '198.51.100.7') })).status === 401, 'signature for another path → 401');
    const viaProxy = await fetch(base + P, { headers: { 'X-FindFix-Client-IP': '198.51.100.9', 'X-FindFix-Edge-Ts': '1', 'X-FindFix-Edge-Sig': 'f'.repeat(64) } });
    ok(viaProxy.status === 200, 'through the website edge, browser-supplied X-FindFix-* headers are replaced by the edge signature → 200');
  } else console.log('N0: trusted-ingress section skipped (FINDFIX_EDGE_KEY / N0_ORIGIN not set)');

  // 9. N0 exposure: only the allowlisted public routes answer through the website origin.
  console.log('exposure (Phase G)');
  {
    const ctx = await ctxFor(1280, 900); const page = await ctx.newPage();
    await page.goto(base + '/');
    const probe = await page.evaluate(async () => {
      const paths = ['/api/platform/waitlist', '/api/platform/acquisition/analytics', '/api/platform/login', '/api/tenants', '/api/customers', '/api/jobs', '/api/finance/documents', '/api/marketplace/requests', '/api/subscription', '/api/public/providers', '/api/public/founding', '/app.html', '/platform.html', '/join.html', '/api/health', '/healthz', '/api/platform/waitlist/export', '/api/platform/privacy-notices', '/acceptance/', '/api/public/waitlist/config?x=1'];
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
console.log(`\nREGISTRATION TESTS PASSED (real Core N0 edge ${coreCommit}, synthetic database)`);
