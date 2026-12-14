import { test, before } from 'node:test';
import { spawnSync } from 'node:child_process';
import { validateSiteUrl } from '../scripts/release.mjs';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { integration as INTEGRATION } from '../src/config/integration.mjs';
const loginUrl = INTEGRATION.loginUrl;

const dist = new URL('../dist/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const prodDir = new URL('../dist-production/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const PROD_SITE = 'https://site.release-test.org';
const pages = { '/': 'index.html', '/features': 'features.html', '/solutions': 'solutions.html', '/how-it-works': 'how-it-works.html', '/pricing': 'pricing.html', '/about': 'about.html', '/faq': 'faq.html', '/contact': 'contact.html', '/marketplace': 'marketplace.html', '/partner': 'partner.html', '/business': 'business.html', '/growth': 'growth.html', '/pay': 'pay.html', '/pro': 'pro.html', '/founding': 'founding.html', '/register': 'register.html', '/register/manage': 'register/manage.html' };
// Pre-registration pages are the only ones allowed a form/buttons: they post to the real Core App API (tests/register.mjs).
const FORM_PAGES = new Set(['register.html', 'register/manage.html']);
const legalPages = { '/privacy': 'privacy.html', '/registration-terms': 'registration-terms.html' };
const html = (f) => readFileSync(join(dist, f), 'utf8');
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

test('every page is built with SEO + OG metadata, one h1, th lang', () => {
  for (const [path, f] of Object.entries(pages)) {
    const h = html(f);
    assert.match(h, /<html lang="th"/, path);
    assert.match(h, /<title>[^<]{8,}<\/title>/, path);
    assert.match(h, /<meta name="description" content="[^"]{40,}/, path);
    assert.match(h, /<link rel="canonical" href="https?:\/\//, path);
    for (const p of ['og:title', 'og:description', 'og:image', 'og:url']) assert.ok(h.includes(`property="${p}"`), `${path} ${p}`);
    assert.equal((h.match(/<h1[ >]/g) || []).length, 1, `${path} h1 count`);
    assert.ok(h.includes('id="main"') && h.includes('skip-link'), `${path} landmarks`);
    // Meaningful images need a text alternative; purely decorative ones are explicitly hidden (alt="" + aria-hidden).
    for (const img of h.match(/<img [^>]*>/g) || []) assert.ok(/alt="[^"]+"/.test(img) || (/\salt(=""|(?=[\s/>]))/.test(img) && /aria-hidden="true"/.test(img)), `${path} img alt ${img.slice(0, 120)}`);
  }
});

test('internal links resolve to built pages or assets', () => {
  const known = new Set([...Object.keys(pages), ...Object.keys(legalPages)]);
  for (const f of Object.values(pages)) {
    for (const m of html(f).matchAll(/href="(\/[^"#]*)(#[^"]*)?"/g)) {
      const p = m[1].split('?')[0];
      if (known.has(p) || existsSync(join(dist, p.slice(1)))) continue;
      assert.fail(`${f}: broken link ${p}`);
    }
  }
});

test('anchors used in links exist on target page', () => {
  for (const f of Object.values(pages)) {
    for (const m of html(f).matchAll(/href="(\/[^"#]*)#([^"]+)"/g)) {
      const target = pages[m[1]] ?? 'index.html';
      assert.ok(html(target).includes(`id="${m[2]}"`), `${f} -> ${m[1]}#${m[2]}`);
    }
  }
});

test('logo is the byte-identical original asset', () => {
  assert.equal(sha(join(dist, 'findfix-logo.jpeg')), sha(new URL('../../assets/findfix-logo.jpeg', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')));
});

before(() => {
  const r = spawnSync('npx', ['astro', 'build'], { shell: true, encoding: 'utf8', env: { ...process.env, FINDFIX_RELEASE: 'production-dryrun', PUBLIC_FINDFIX_RELEASE: 'production', FINDFIX_PROFILE: 'informational', PUBLIC_FINDFIX_PROFILE: 'informational', SITE_URL: PROD_SITE, FINDFIX_OUT_DIR: 'dist-production' } });
  assert.equal(r.status, 0, 'production build failed: ' + r.stdout + r.stderr);
});

test('preview/unreleased build is noindex with Disallow robots and no sitemap', () => {
  for (const f of Object.values(pages)) assert.match(html(f), /<meta name="robots" content="noindex, nofollow"/, f);
  assert.match(readFileSync(join(dist, 'robots.txt'), 'utf8'), /Disallow: \//);
  assert.ok(!existsSync(join(dist, 'sitemap-index.xml')) && !existsSync(join(dist, 'sitemap-0.xml')));
});

test('production gate rejects missing, non-https, local, placeholder and non-origin SITE_URL', () => {
  for (const bad of [undefined, '', 'not a url', 'http://findfix.net', 'https://localhost:3001', 'https://127.0.0.1', 'https://192.168.1.5', 'https://intranet', 'https://x.example', 'https://findfix.net/app', 'https://findfix.net/?a=1'])
    assert.ok(validateSiteUrl(bad), 'should reject ' + bad);
  assert.equal(validateSiteUrl('https://findfix.net'), null);
});

test('production build: indexable, https canonicals/OG, no localhost anywhere, sitemap + robots', () => {
  for (const [path, f] of Object.entries(pages)) {
    const h = readFileSync(join(prodDir, f), 'utf8');
    if (path === '/register/manage') { assert.match(h, /name="robots" content="noindex/, 'the data-subject tool is never indexed'); continue; }
    assert.ok(!/name="robots"/.test(h), path + ' must be indexable in production');
    const canonical = h.match(/<link rel="canonical" href="([^"]+)"/)[1];
    assert.equal(canonical, PROD_SITE + (path === '/' ? '/' : path), path);
    assert.ok(h.includes('content="' + PROD_SITE + (path === '/' ? '/' : path) + '"'), path + ' og:url');
  }
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
  for (const file of walk(prodDir).filter((p) => /\.(html|xml|txt|js|css)$/.test(p))) {
    assert.ok(!/(127\.0\.0\.1|localhost|:3001)/.test(readFileSync(file, 'utf8')), 'local URL leaked into ' + file);
  }
  const sm = readFileSync(join(prodDir, 'sitemap-0.xml'), 'utf8');
  for (const p of Object.keys(pages).filter((x) => x !== '/register/manage')) assert.ok(sm.includes(PROD_SITE + (p === '/' ? '/' : p) + '</loc>'), 'sitemap missing ' + p);
  assert.ok(!sm.includes('404'));
  assert.equal(readFileSync(join(prodDir, 'robots.txt'), 'utf8'), `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /register/manage\n\nSitemap: ${PROD_SITE}/sitemap-index.xml\n`);
});

test('no invented claims: no prices, reviews, customer stats, or live signup/login controls', async () => {
  // The only prices allowed anywhere are the Founder-approved launch model, only on /pricing (FINDFIX-WEB-INTEGRATION-001).
  const { launchModel } = await import('../src/config/pricing.mjs');
  const approved = new Set(launchModel.plans.map((p) => p.monthlyTHB).filter((x) => x > 0).map((x) => new Intl.NumberFormat('th-TH').format(x)));
  for (const f of Object.values(pages)) {
    if (FORM_PAGES.has(f)) continue;
    const text = html(f).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ');
    if (f === 'pricing.html') {
      assert.ok(!/(฿|THB)/.test(text), 'pricing shows a currency symbol outside the approved wording');
      for (const m of text.matchAll(/([\d,]+)\s*บาท/g)) assert.ok(approved.has(m[1]), `pricing.html shows an unapproved price ${m[1]} บาท`);
      assert.match(text, /ยังไม่เปิดชำระเงินผ่านระบบ/, 'launch terms must say payment is not open');
    } else assert.ok(!/(฿|บาท\s*\/|\d+\s*บาท|THB)/.test(text), `${f} contains a price`);
    assert.ok(!/(รีวิว|ลูกค้ากว่า|กว่า\s*\d+\s*(ร้าน|กิจการ)|\d+\+?\s*กิจการ|5\s*ดาว)/.test(text), `${f} contains review/customer stat`);
    assert.ok(!/<form[\s>]/.test(html(f)), `${f} contains a form outside the pre-registration pages`);
    assert.ok(!/>\s*(สมัครใช้งาน|เริ่มใช้ฟรี|ทดลองใช้ฟรี)\s*</.test(html(f)), `${f} has a CTA for an unavailable action`);
    // Sign-in exists only for existing accounts and only to the verified Core sign-in URL (FF-WEB-V5-COMMERCIAL-001).
    for (const m of html(f).matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>[^<]*เข้าสู่ระบบ\s*</g)) assert.equal(m[1], loginUrl, `${f}: sign-in link must go to the verified Core sign-in URL`);
    if (!loginUrl) assert.ok(!/>\s*เข้าสู่ระบบ\s*</.test(html(f)), `${f} shows sign-in before its URL is verified`);
  }
});

test('no placeholder links or dead buttons', () => {
  for (const f of Object.values(pages)) {
    const h = html(f);
    assert.ok(!/href="#"|href=""|href="javascript:/.test(h), `${f} dead link`);
    if (FORM_PAGES.has(f)) continue;
    for (const b of h.match(/<button[^>]*>/g) || []) assert.match(b, /id="menu-btn"/, `${f} unexpected button ${b}`);
  }
});

// Customer-facing copy must read as a finished commercial product (FF-WEB-003-R1).
const BANNED = [/อยู่ระหว่างพัฒนา/, /SaaS ก่อน/, /Marketplace ทีหลัง/, /ระบบยังไม่เสร็จ/, /รอ Backend/i, /รอ Integration/i, /ภาพประกอบแนวคิด/, /แผนระยะถัดไป/, /ยังไม่เปิด(ให้)?(สมัคร|ใช้งาน)/, /ยังไม่ประกาศ/, /development|milestone|backend/i];
const visibleText = (h) => h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ').replace(/<div class="preview-slot"[\s\S]*?<\/div>/g, ' ').replace(/<[^>]+>/g, ' ');
test('no development-status or internal-strategy wording in customer-facing pages', () => {
  for (const f of [...Object.values(pages), '404.html']) for (const re of BANNED) assert.ok(!re.test(visibleText(html(f))), `${f} contains banned wording ${re}`);
});

test('production output contains no preview review slots and no banned wording', () => {
  for (const f of [...Object.values(pages), '404.html']) {
    const h = readFileSync(join(prodDir, f), 'utf8');
    assert.ok(!h.includes('data-preview-slot'), `${f} leaks a preview slot into production`);
    for (const re of BANNED) assert.ok(!re.test(visibleText(h)), `${f} ${re}`);
  }
});

test('website assets only', () => {
  assert.ok(readdirSync(dist).includes('_astro'));
});

test('static visual files are valid standalone SVG (FF-WEB-004)', async () => {
  const dir = join(dist, 'media');
  const files = readdirSync(dir).filter((f) => f.endsWith('.svg'));
  assert.ok(files.length >= 1, 'no /media/*.svg emitted');
  for (const f of files) {
    const s = readFileSync(join(dir, f), 'utf8');
    assert.match(s, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/, f);
    assert.ok(!/data-astro-cid/.test(s), `${f} contains Astro scoping attributes (invalid XML)`);
    assert.ok(!/<script/i.test(s), `${f} must not contain script`);
  }
  // N0-WEB-FINAL: the platform-blue hero rasters stay built (fallback and /pro, /how-it-works). The PRODUCTION hero is chosen by the
  // release gate: FF-WEB-001 once the Founder released it (FF-WEB-RELEASE-001), the platform raster otherwise. Either way it must be
  // the responsive 720/1080/1460 WebP set with explicit 1460×912 size and high fetch priority.
  // FF-WEB-V5-COMMERCIAL-001: the production hero is the real dashboard screen (720/1440 WebP, 1440×900, high priority, disclosed).
  const prodHome = readFileSync(join(prodDir, 'index.html'), 'utf8');
  const img = prodHome.match(/<figure class="hero-shot"[\s\S]*?<img [^>]*>/)?.[0].match(/<img [^>]*>/)?.[0] ?? '';
  assert.ok(img, 'production hero image missing');
  assert.ok(img.includes('src="/product/app-dashboard-1440.webp"') && img.includes('srcset="/product/app-dashboard-720.webp 720w, /product/app-dashboard-1440.webp 1440w"'), `production hero srcset: ${img.slice(0, 160)}`);
  assert.match(img, /width="1440" height="900"/); assert.match(img, /fetchpriority="high"/); assert.match(img, /loading="eager"/);
  assert.match(prodHome, /หน้าจอจริงจาก FindFix Public Beta · ข้อมูลตัวอย่างสมมติ/, 'real-screen and synthetic-data disclosure');
  assert.ok(Buffer.byteLength(readFileSync(join(prodDir, 'product', 'app-dashboard-1440.webp'))) <= 120000, 'hero 1440 over budget');
  for (const w of [720, 1080, 1460]) {
    const b = readFileSync(join(dir, `platform-blue-${w}.webp`));
    assert.equal(b.subarray(8, 12).toString(), 'WEBP', `platform-blue-${w}.webp is not WebP`);
  }
});

test('startup script does not read layout synchronously (FF-WEB-004 root cause)', () => {
  const src = readFileSync(new URL('../src/layouts/Base.astro', import.meta.url), 'utf8');
  const script = src.slice(src.indexOf('<script>'), src.indexOf('</script>', src.indexOf('<script>')));
  const code = script.replace(/\/\/[^\n]*/g, ''); // ignore comments
  // Layout reads are only allowed inside event handlers (pointermove), never at startup.
  assert.ok(!/scrollY|offsetHeight|offsetTop|getComputedStyle/.test(code), 'startup script forces layout');
});

test('pre-registration forms: real endpoints, honeypot, consent, no success state visible before an API answer', () => {
  const r = html('register.html');
  const js = (h) => [...h.matchAll(/<script type="module" src="([^"]+)"/g)].map((m) => readFileSync(join(dist, m[1].slice(1)), 'utf8')).join('\n') + h;
  assert.ok(js(r).includes('/api/public/waitlist'), 'register page posts to the Core App waitlist API');
  assert.match(r, /name="website"[^>]*tabindex="-1"/, 'honeypot present and out of tab order');
  assert.match(r, /name="consent"/);
  for (const panel of ['done', 'existing', 'otp', 'form', 'closed', 'unavailable']) assert.match(r, new RegExp('data-panel="' + panel + '"[^>]*hidden'), panel + ' panel hidden until the API answers');
  assert.match(r, /name="kind" value="TECHNICIAN"/); assert.match(r, /name="kind" value="BUSINESS"/);
  // N0 Core 9ab462f: four kinds exist; the page shows only those the live config lists (applyOffer in the page script).
  for (const k of ['CORPORATE_CUSTOMER', 'CONSUMER']) assert.match(r, new RegExp(`data-kind="${k}"[^>]*><input type="radio" name="kind" value="${k}"`));
  assert.ok(!/value="CORPORATE"[ >]/.test(r), 'no unknown kind codes');
  assert.ok(js(html('register/manage.html')).includes('/api/public/waitlist/manage'));
});

test('founding campaign: 1,000 is labelled as a target, no invented benefits or guarantees', () => {
  const t = visibleText(html('founding.html'));
  assert.ok(t.includes('1,000') && t.includes('เป้าหมาย') && t.includes('ไม่ใช่จำนวนผู้ลงทะเบียน'));
  assert.ok(!/(ตลอดชีพ|ฟรีตลอด|การันตี|รับประกันรายได้|รายได้\s*\d)/.test(t), 'invented benefit/guarantee');
  assert.ok(html('founding.html').includes('variant=founding-1000'), 'campaign attribution on CTAs');
});

test('legal pages: drafts render only in preview with a review notice; production omits them until approved', () => {
  for (const f of Object.values(legalPages)) {
    assert.ok(html(f).includes('data-preview-slot'), f + ' must carry the draft review notice in preview');
    assert.equal((html(f).match(/<h1[ >]/g) || []).length, 1, f + ' h1');
    assert.ok(!existsSync(join(prodDir, f)), f + ' must not be built for production while unapproved');
  }
  for (const f of Object.values(pages)) assert.ok(!/href="\/(privacy|registration-terms)"/.test(readFileSync(join(prodDir, f), 'utf8')), f + ' links an unapproved legal page in production');
});

test('structured data is valid JSON-LD on every page', () => {
  for (const f of Object.values(pages)) for (const m of html(f).matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => JSON.parse(m[1]), f);
});

test('informational production output: registration static-closed, no API use, strict headers, no internal routes', async () => {
  const reg = readFileSync(join(prodDir, 'register.html'), 'utf8');
  assert.match(reg, /id="reg" data-state="closed" data-static="closed"/, 'register page is closed by build, not by a runtime answer');
  assert.match(reg, /data-panel="closed" class="reg-panel">/, 'closed panel visible without JavaScript');
  const mg = readFileSync(join(prodDir, 'register', 'manage.html'), 'utf8');
  assert.match(mg, /ยังไม่มีข้อมูลการลงทะเบียนให้จัดการ/); assert.match(mg, /id="mg" hidden/);
  for (const f of ['app.html', 'platform.html', 'join.html', 'portal.html', 'acceptance', 'api']) assert.ok(!existsSync(join(prodDir, f)), `${f} must not exist in the website build`);
  const { headersFile, inlineScriptHashes } = await import('../scripts/gen-headers.mjs');
  const h = headersFile(prodDir);
  const csp = h.match(/Content-Security-Policy: (.*)/)[1];
  assert.ok(!/script-src[^;]*'unsafe-inline'/.test(csp), 'no unsafe-inline scripts');
  assert.ok(inlineScriptHashes(prodDir).length >= 1 && inlineScriptHashes(prodDir).every((x) => csp.includes(x)), 'every inline script is hashed');
  assert.match(csp, /frame-ancestors 'none'/); assert.ok(!/https?:\/\//.test(csp), 'no third-party origins');
  assert.match(h, /Strict-Transport-Security: max-age=31536000\n/, 'HSTS without includeSubDomains (unrelated subdomains untouched)');
  assert.match(h, /\/_astro\/\*\n  Cache-Control: public, max-age=31536000, immutable/);
  const robots = readFileSync(join(prodDir, 'robots.txt'), 'utf8');
  assert.match(robots, /Disallow: \/api\//); assert.match(robots, /Disallow: \/register\/manage/);
  const sm = readdirSync(prodDir).filter((f) => /^sitemap-\d+\.xml$/.test(f)).map((f) => readFileSync(join(prodDir, f), 'utf8')).join('');
  assert.ok(sm.includes(PROD_SITE + '/') && !sm.includes('/register/manage') && !sm.includes('/404'), 'sitemap: public pages only');
});

// ---- FF-WEB-VISUAL-002: gated visual assets -------------------------------------------------------------------------
test('unreleased visual assets never reach production: no /visuals/ reference, and pruning removes the files', async () => {
  const { pruneVisuals } = await import('../scripts/prune-visuals.mjs');
  const { visuals, logosReleased } = await import('../src/config/visuals.mjs');
  const { releasedFiles } = await import('../src/config/visuals.mjs');
  const allowed = new Set(releasedFiles());
  for (const f of [...Object.values(pages), '404.html']) {
    const h = readFileSync(join(prodDir, f), 'utf8');
    // every /visuals/ reference in production must be a released file — nothing else may be linked
    for (const m of h.matchAll(/\/visuals\/([\w.-]+)/g)) assert.ok(allowed.has(m[1]), `${f} references unreleased /visuals/${m[1]} in production`);
    for (const m of h.matchAll(/data-visual="([\w-]+)"/g)) assert.ok(visuals[m[1]]?.released, `${f} renders unreleased ${m[1]} in production`);
    assert.ok(!/data-visual="FF-HERO-/.test(h), `${f} shows a B04 banner in production`);
    if (!logosReleased) assert.ok(!/\/visuals\/logo-/.test(h), `${f} shows an unreleased logo`);
  }
  const r = pruneVisuals(prodDir);
  // after pruning, exactly the released files remain, and each one referenced by a page exists
  const left = existsSync(join(prodDir, 'visuals')) ? readdirSync(join(prodDir, 'visuals')) : [];
  assert.deepEqual([...left].sort(), [...r.kept].sort());
  for (const f of left) assert.ok(allowed.has(f), `pruning left unreleased ${f}`);
});

test('preview: every referenced visual exists, hero composite is responsive and prioritised, no masters or concepts shipped', () => {
  const files = new Set(readdirSync(join(dist, 'visuals')));
  for (const f of files) assert.ok(!/master|concept|contact|sheet|\.png$/i.test(f) || /^(favicon-32|apple-touch-icon)\.png$/.test(f), `${f} must not ship`);
  for (const f of [...Object.values(pages), '404.html']) for (const m of html(f).matchAll(/\/visuals\/([\w.-]+)/g)) assert.ok(files.has(m[1]), `${f} → missing /visuals/${m[1]}`);
  const hero = html('index.html').match(/<figure class="hero-shot"[\s\S]*?<\/figure>/)?.[0] ?? '';
  assert.match(hero, /srcset="\/product\/app-dashboard-720\.webp 720w, \/product\/app-dashboard-1440\.webp 1440w"/);
  assert.match(hero, /width="1440" height="900"/);
  assert.match(hero, /fetchpriority="high"/);
  assert.match(hero, /หน้าจอจริงจาก FindFix Public Beta · ข้อมูลตัวอย่างสมมติ/);
  // the Pay banner states online payment, which does not exist: preview shows it only with its blocking note
  const pay = html('pay.html');
  if (pay.includes('data-visual="FF-HERO-005"')) assert.match(pay, /ห้ามเผยแพร่/);
});

test('blocked assets (unsafe work, unsupported claims, AI-drawn logos) render in no build', async () => {
  const { visuals } = await import('../src/config/visuals.mjs');
  const blocked = Object.values(visuals).filter((v) => v.blocked);
  assert.ok(blocked.length >= 8, 'B04 ×6 + FF-SVC-001/002 must stay blocked');
  for (const dir of [dist, prodDir]) for (const f of [...Object.values(pages), '404.html']) {
    const h = readFileSync(join(dir, f), 'utf8');
    for (const v of blocked) {
      assert.ok(!h.includes(`data-visual="${v.id}"`), `${dir} ${f} renders blocked ${v.id}`);
      for (const file of [v.desktop?.file, v.mobile?.file].filter(Boolean)) assert.ok(!h.includes(`/visuals/${file}`), `${f} references blocked file ${file}`);
    }
  }
});

test('launch commercial model stays off the production site until the Founder approves publication', async () => {
  const { launchModel } = await import('../src/config/pricing.mjs');
  const h = readFileSync(join(prodDir, 'pricing.html'), 'utf8');
  if (!launchModel.publicApproved) { assert.ok(!/FINDFIX FREE|FINDFIX BUSINESS|FINDFIX TEAM|\d\s*บาท/.test(h), 'unapproved launch prices leak into production'); }
});

test('application links: only the verified root and sign-in, honest Public Beta wording', async () => {
  const { integration } = await import('../src/config/integration.mjs');
  const appUrl = integration.app?.url ?? null;
  for (const f of Object.values(pages)) {
    const h = readFileSync(join(prodDir, f), 'utf8');
    const links = [...h.matchAll(/<a\b[^>]*href="(https?:\/\/app\.findfix\.net[^"]*)"[^>]*>([\s\S]*?)<\/a>/g)];
    if (!appUrl) { assert.equal(links.length, 0, `${f} links the application before its URL is verified`); continue; }
    for (const [tag, href, inner] of links) {
      const text = inner.replace(/<[^>]+>/g, '').trim();
      if (href === integration.loginUrl) { assert.match(text, /เข้าสู่ระบบ/, `${f}: sign-in link label: "${text}"`); continue; }
      assert.equal(href, 'https://app.findfix.net/', `${f}: only the application root and sign-in may be linked (no storefront, waitlist, sign-up or platform): ${href}`);
      assert.match(text, /Public Beta|ข้อมูลทดสอบเท่านั้น/, `${f}: application link must state its beta status: "${text}"`);
      assert.ok(!/สมัครเลย|สมัครฟรี|เปิดใช้งานแล้ว|เริ่มใช้งานเลย|จองเลย/.test(text), `${f}: application link overclaims: "${text}"`);
    }
  }
  const home = readFileSync(join(prodDir, pages['/']), 'utf8');
  assert.ok(appUrl === null || home.includes(`href="${appUrl}"`), 'the verified application link is present on the home page');
});
