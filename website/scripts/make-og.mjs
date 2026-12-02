// Renders the social-sharing cards (1200×630) to public/og/*.png with the site's own web fonts and the ORIGINAL logo file
// (placed unmodified, never redrawn). Text carries no claims beyond the page it represents. Re-run after changing a card.
//   node scripts/make-og.mjs
import { readFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = new URL('../', import.meta.url);
const font = (f) => readFileSync(new URL(`node_modules/@fontsource/ibm-plex-sans-thai/files/${f}`, root)).toString('base64');
const logo = readFileSync(new URL('public/findfix-logo.jpeg', root)).toString('base64');
const faces = [['thai', 400], ['thai', 600], ['latin', 400], ['latin', 600]].map(([s, w]) => `@font-face{font-family:'P';font-weight:${w};src:url(data:font/woff2;base64,${font(`ibm-plex-sans-thai-${s}-${w}-normal.woff2`)}) format('woff2');unicode-range:${s === 'thai' ? 'U+0E01-0E5B,U+200B-200D,U+25CC' : 'U+0000-00FF'}}`).join('');

export const cards = {
  default: { l1: 'ลูกค้า ช่าง ธุรกิจ', l2: 'เติบโตไปด้วยกัน', sub: 'เครือข่ายงานบริการที่เชื่อมลูกค้ากับช่างและธุรกิจบริการ' },
  founding: { l1: 'โครงการช่างผู้ก่อตั้ง', l2: '1,000 คน', sub: 'เป้าหมายของโครงการ ไม่ใช่จำนวนผู้ลงทะเบียน' },
};
const html = (c) => `<!doctype html><meta charset="utf-8"><style>${faces}
*{box-sizing:border-box;margin:0}body{width:1200px;height:630px;font-family:'P',sans-serif;background:linear-gradient(165deg,#fff 0%,#eef5ff 100%);color:#06234d;position:relative;overflow:hidden}
.bar{position:absolute;left:0;right:0;top:0;height:10px;background:linear-gradient(90deg,#06234d 0 34%,#005bc5 34% 66%,#169c46 66% 84%,#ffc107 84% 100%)}
.logo{position:absolute;left:72px;top:64px;height:128px;border-radius:14px}
h1{position:absolute;left:72px;top:230px;font-weight:600;font-size:96px;line-height:1.22;letter-spacing:-.01em}
h1 span{display:block;white-space:nowrap}h1 .a{color:#005bc5}
p{position:absolute;left:72px;right:72px;bottom:74px;font-size:34px;line-height:1.5;color:#3d4b60;font-weight:400}
.d{position:absolute;right:72px;top:92px;font-size:30px;color:#5f6b7d;font-weight:600;letter-spacing:.02em}
</style><div class="bar"></div><img class="logo" src="data:image/jpeg;base64,${logo}"><div class="d">findfix.net</div>
<h1><span>${c.l1}</span><span class="a">${c.l2}</span></h1><p>${c.sub}</p>`;

if (process.argv[1]?.endsWith('make-og.mjs')) {
  const out = fileURLToPath(new URL('public/og/', root)); mkdirSync(out, { recursive: true });
  const b = await chromium.launch(); const page = await b.newPage({ viewport: { width: 1200, height: 630 } });
  for (const [name, c] of Object.entries(cards)) { await page.setContent(html(c)); await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(300); await page.screenshot({ path: `${out}${name}.png` }); console.log('og', name); }
  await b.close();
}
