// Captures populated Core App screens from a PRIVATE reproduction of the UAT-001 synthetic environment: Core 9ab462f extracted with
// git archive, a separate database on the private synthetic cluster, seeded by the Core's own scripts/uat-seed.js through the real API.
// The shared findfix_uat database is never touched. Usage: UAT_APP=<extracted Core dir> OUT=<dir> node tests/integration/capture-populated.cjs
// Signs in through the real /api/login with the synthetic owner account created by scripts/uat-seed.js. Pixels are not edited.
const path = require('node:path');
const { createRequire } = require('node:module');
const req = createRequire('C:/Projects/FindFix-Web/website/package.json');
const { chromium } = req('playwright');
const { PASSWORD } = require(path.join(process.env.UAT_APP, 'scripts/lib/mp-fixture'));
const OUT = process.env.OUT; require('node:fs').mkdirSync(OUT, { recursive: true });
const ORIGIN = 'http://127.0.0.1:3295';
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'th-TH', reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(ORIGIN + '/');
  const r = await page.evaluate(async (pw) => { const x = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ email: 'uat-p1@example.test', password: pw, slug: 'uat-p1' }) }); return x.status; }, PASSWORD);
  console.log('login', r);
  await page.goto(ORIGIN + '/'); await page.waitForTimeout(2500);
  for (const [file, menu] of [['business-calendar', /ปฏิทินงาน/], ['growth', /การเติบโตและลูกค้า/], ['pay-finance', /การเงินและเอกสาร/], ['pro-contracts', /สัญญาองค์กรและ SLA/]]) {
    await page.locator('nav, aside').first().getByText(menu).first().click();
    await page.waitForTimeout(1800);
    await page.screenshot({ path: path.join(OUT, file + '.png') });
    console.log('shot', file);
  }
  await b.close();
})().catch((e) => { console.error(e.message); process.exit(1); });
