import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const dist = new URL('../dist/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const pages = { '/': 'index.html', '/features': 'features.html', '/solutions': 'solutions.html', '/how-it-works': 'how-it-works.html', '/pricing': 'pricing.html', '/about': 'about.html', '/faq': 'faq.html', '/contact': 'contact.html' };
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
    for (const img of h.match(/<img [^>]*>/g) || []) assert.match(img, /alt="[^"]+"/, `${path} img alt`);
  }
});

test('internal links resolve to built pages or assets', () => {
  const known = new Set(Object.keys(pages));
  for (const f of Object.values(pages)) {
    for (const m of html(f).matchAll(/href="(\/[^"#]*)(#[^"]*)?"/g)) {
      const p = m[1];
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

test('sitemap and robots are generated', () => {
  assert.ok(existsSync(join(dist, 'sitemap-index.xml')));
  const sm = readFileSync(join(dist, 'sitemap-0.xml'), 'utf8');
  for (const p of Object.keys(pages)) assert.ok(sm.includes(`<loc>`) && (p === '/' || sm.includes(p)), p);
  assert.ok(!sm.includes('404'));
  const robots = readFileSync(join(dist, 'robots.txt'), 'utf8');
  assert.match(robots, /User-agent: \*/);
  assert.match(robots, /Sitemap: https?:\/\//);
});

test('no invented claims: no prices, reviews, customer stats, or live signup/login controls', () => {
  for (const f of Object.values(pages)) {
    const text = html(f).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ');
    assert.ok(!/(฿|บาท\s*\/|\d+\s*บาท|THB)/.test(text), `${f} contains a price`);
    assert.ok(!/(รีวิว|ลูกค้ากว่า|กว่า\s*\d+\s*(ร้าน|กิจการ)|\d+\+?\s*กิจการ|5\s*ดาว)/.test(text), `${f} contains review/customer stat`);
    assert.ok(!/<form[\s>]/.test(html(f)), `${f} contains a form with no backend`);
    assert.ok(!/>\s*(สมัครใช้งาน|เข้าสู่ระบบ|เริ่มใช้ฟรี|ทดลองใช้ฟรี)\s*</.test(html(f)), `${f} has a CTA for an unavailable action`);
  }
});

test('no placeholder links or dead buttons', () => {
  for (const f of Object.values(pages)) {
    const h = html(f);
    assert.ok(!/href="#"|href=""|href="javascript:/.test(h), `${f} dead link`);
    for (const b of h.match(/<button[^>]*>/g) || []) assert.match(b, /id="menu-btn"/, `${f} unexpected button ${b}`);
  }
});

test('website assets only', () => {
  assert.ok(readdirSync(dist).includes('_astro'));
});
