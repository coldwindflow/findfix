// FF-WEB-001 (v2) homepage hero: lays out EXISTING assets only — two real Core App screenshots and the package's transparent
// person cut-out — in device frames under the brand roof, then renders 1460/1080/720 WebP. No generated imagery, no edited UI:
// screenshots are only cropped (desktop: the 146 px header strip that shows the tenant code) and scaled.
// node scripts/compose-hero.mjs <business-calendar-desktop.png @2x> <partner-home-mobile.png @2x> <ff-web-001-person-cutout.png> <outDir>
import { chromium } from 'playwright';
import sharp from 'sharp';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const [cal, phone, person, out] = process.argv.slice(2);
if (!out) { console.error('usage: compose-hero.mjs <calendar> <phone> <person> <outDir>'); process.exit(1); }
mkdirSync(out, { recursive: true });
const HEADER = 146; // device px at @2x: the app header row ("สมชายแอร์เซอร์วิส / uat-p1"), cropped away
const calMeta = await sharp(cal).metadata();
const calCrop = await sharp(cal).extract({ left: 0, top: HEADER, width: calMeta.width, height: calMeta.height - HEADER }).png().toBuffer();
const uri = (b, t = 'image/png') => `data:${t};base64,${Buffer.from(b).toString('base64')}`;
const html = `<!doctype html><html><head><style>
  html,body{margin:0;width:1460px;height:912px;overflow:hidden}
  .c{position:relative;width:1460px;height:912px;background:linear-gradient(180deg,#f7faff 0%,#edf3fc 100%)}
  .glow{position:absolute;inset:auto -10% -30% 30%;height:70%;background:radial-gradient(closest-side,rgba(0,91,197,.10),transparent)}
  svg.roof{position:absolute;left:0;top:0;width:1460px;height:912px}
  .desk{position:absolute;left:46px;top:262px;width:800px;padding:14px 14px 18px;border-radius:24px;background:#06234d;box-shadow:0 40px 80px -36px rgba(6,35,77,.55)}
  .desk img{display:block;width:100%;border-radius:12px}
  .phone{position:absolute;left:706px;top:338px;width:236px;padding:9px;border-radius:38px;background:#06234d;box-shadow:0 36px 70px -30px rgba(6,35,77,.6)}
  .phone .scr{height:470px;overflow:hidden;border-radius:30px;background:#fff}
  .phone img{display:block;width:100%}
  .person{position:absolute;right:-28px;bottom:0;height:790px}
  .floor{position:absolute;left:0;right:0;bottom:0;height:90px;background:linear-gradient(180deg,rgba(237,243,252,0),#edf3fc 70%)}
</style></head><body><div class="c"><div class="glow"></div>
<svg class="roof" viewBox="0 0 1460 912"><defs><linearGradient id="b" x1="0" x2="1"><stop offset="0" stop-color="#0a3d91"/><stop offset="1" stop-color="#1f74e0"/></linearGradient><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#ffd23f"/><stop offset="1" stop-color="#f5a700"/></linearGradient></defs>
<path d="M150 268 L742 70" stroke="url(#b)" stroke-width="34" stroke-linecap="round" fill="none"/><path d="M742 70 L1330 268" stroke="url(#g)" stroke-width="34" stroke-linecap="round" fill="none"/></svg>
<div class="desk"><img src="${uri(calCrop)}"></div>
<div class="phone"><div class="scr"><img src="${uri(readFileSync(phone))}"></div></div>
<img class="person" src="${uri(readFileSync(person))}"><div class="floor"></div></div></body></html>`;
const b = await chromium.launch();
const pg = await b.newPage({ viewport: { width: 1460, height: 912 }, deviceScaleFactor: 2 });
await pg.setContent(html, { waitUntil: 'load' });
const master = await pg.screenshot({ type: 'png' });
await b.close();
await sharp(master).toFile(join(out, 'ff-web-001-home-hero-v2-master.png'));
const sizes = [];
for (const [w, q] of [[1460, 80], [1080, 80], [720, 82]]) {
  const f = join(out, `ff-web-001-home-hero-v2-${w}w.webp`);
  let quality = q, info;
  do { info = await sharp(master).resize({ width: w }).webp({ quality, effort: 6 }).toFile(f); quality -= 4; } while (w === 1460 && info.size > 120000 && quality > 50);
  sizes.push(`${w}w ${info.width}x${info.height} ${info.size}B q${quality + 4}`);
}
console.log(sizes.join(' | '));
