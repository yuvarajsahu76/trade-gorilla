/**
 * QA for the browser-only build (no server): LIVE feed, a real simulated fill,
 * persistence across reload, and honest degradation when the stream drops.
 * Usage: node scripts/static-qa.mjs [baseUrl] [outDir]
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8080/trade-gorilla/';
const OUT = process.argv[3] ?? '/downloads';
mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('console', (message) => {
  if (message.type() === 'error' && !/ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(message.text())) errors.push(message.text());
});

const status = async () => (await page.locator('header span[title]').first().innerText()).replace(/\s+/g, ' ').trim();
const equity = async () => {
  const text = await page.locator('header').first().innerText();
  const match = text.match(/\$[\d,]+\.\d{2}/);
  return match ? match[0] : null;
};

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.waitForTimeout(4000);
check('app boots with no server (static files only)', await page.locator('text=TOTAL EQUITY').first().isVisible());
let live = '';
for (let i = 0; i < 15; i += 1) {
  live = await status();
  if (live.includes('LIVE')) break;
  await page.waitForTimeout(1500);
}
check('Binance stream reports LIVE in the browser build', live.includes('LIVE'), live);
const equityBefore = await equity();
check('dashboard shows an equity figure', Boolean(equityBefore), equityBefore ?? 'none');

// Markets works without the full exchangeInfo download
await page.goto(`${BASE}#/markets`, { waitUntil: 'networkidle' });
await page.waitForTimeout(3000);
const marketRows = await page.locator('tbody tr').count();
check('markets list is populated from the live ticker stream', marketRows > 50, `${marketRows} rows`);

// Trade: filters load on demand, then a real fill
await page.goto(`${BASE}#/trade`, { waitUntil: 'networkidle' });
await page.waitForSelector('canvas', { timeout: 20000 });
await page.waitForTimeout(3500);
await page.locator('input[aria-label="Quantity"]').fill('0.0005');
await page.waitForTimeout(1200);
const review = page.locator('button:has-text("Review buy")');
check('pair filters resolved on demand (review enabled)', !(await review.isDisabled()));
await review.click();
await page.waitForSelector('text=Confirm simulated order');
await page.locator('button:has-text("Confirm buy")').click();
await page.waitForTimeout(4000);
const toast = await page.locator('.fixed.z-50').first().innerText().catch(() => '');
check('a market order fills against live depth', /Bought/.test(toast), toast.replace(/\n/g, ' ').slice(0, 120));

await page.goto(`${BASE}#/portfolio`, { waitUntil: 'networkidle' });
await page.waitForTimeout(3000);
const portfolioText = await page.locator('main').innerText();
check('the fill shows up as a position', /BTC/.test(portfolioText) && /Holdings/.test(portfolioText));
check('the ledger records the trade and the fee', /Buy/.test(portfolioText) && /Fee/.test(portfolioText));
const equityAfter = await equity();

// Persistence across a full reload
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(4000);
const equityReloaded = await equity();
check('account survives a reload (IndexedDB)', equityReloaded === equityAfter, `${equityAfter} -> ${equityReloaded}`);
const stillHeld = /BTC/.test(await page.locator('main').innerText());
check('the position is still there after reload', stillHeld);

// Honest degradation with the network cut
const cdp = await context.newCDPSession(page);
await cdp.send('Network.enable');
await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
await page.waitForTimeout(7000);
const degraded = await status();
check('stream loss degrades to DELAYED/OFFLINE', /OFFLINE|DELAYED/.test(degraded), degraded);
await page.screenshot({ path: `${OUT}/tradegorilla-static-offline.png` });
await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
let recovered = '';
for (let i = 0; i < 20; i += 1) {
  await page.waitForTimeout(1500);
  recovered = await status();
  if (recovered.includes('LIVE')) break;
}
check('stream recovers to LIVE', recovered.includes('LIVE'), recovered);

// Screenshots of the static build
async function shoot(name, { width, height, scale, path }) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, isMobile: width < 500, hasTouch: width < 500 });
  const p = await ctx.newPage();
  await p.goto(`${BASE}#/${path}`, { waitUntil: 'networkidle' });
  await p.waitForTimeout(5000);
  if (path === 'trade') await p.waitForSelector('canvas', { timeout: 20000 }).catch(() => {});
  await p.screenshot({ path: `${OUT}/${name}.png` });
  console.log('saved', `${OUT}/${name}.png`);
  await ctx.close();
}
await shoot('tradegorilla-static-dashboard-desktop', { width: 1440, height: 900, scale: 2, path: '' });
await shoot('tradegorilla-static-dashboard-mobile', { width: 390, height: 844, scale: 3, path: '' });

check('no uncaught console errors', errors.length === 0, errors.slice(0, 3).join(' | '));

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} static-build checks passed`);
if (failed.length) process.exitCode = 1;
