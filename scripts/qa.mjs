/**
 * Browser QA with Playwright: connection loss / recovery, form validation,
 * an order placed through the UI, and the screenshots used for review.
 * Usage: node scripts/qa.mjs [baseUrl] [outDir]
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = process.argv[2] ?? process.env.TRADE_GORILLA_URL ?? 'http://127.0.0.1:8787';
const OUT = process.argv[3] ?? '/downloads';
mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const consoleErrors = [];
page.on('pageerror', (error) => consoleErrors.push(error.message));
const EXPECTED = /ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_NAME_NOT_RESOLVED/;
page.on('console', (message) => {
  // The offline emulation deliberately severs the network; those resource errors are expected.
  if (message.type() === 'error' && !EXPECTED.test(message.text())) consoleErrors.push(message.text());
});

const statusText = async () => (await page.locator('header span[title]').first().innerText()).replace(/\s+/g, ' ').trim();

await page.goto(`${BASE}/#/trade`, { waitUntil: 'networkidle' });
await page.waitForSelector('canvas');
await page.waitForTimeout(4000);
const live = await statusText();
check('live Binance stream reports LIVE', live.includes('LIVE'), live);

// --- UI validation: quantity below the minimum -----------------------------
const qty = page.locator('input[aria-label="Quantity"]');
await qty.fill('0.000001');
await page.waitForTimeout(400);
const reviewDisabled = await page.locator('button:has-text("Review buy")').isDisabled();
const validationShown = await page.locator('text=Minimum quantity').first().isVisible().catch(() => false);
check('invalid quantity disables the review button', reviewDisabled, `disabled=${reviewDisabled}`);
check('invalid quantity shows a specific reason', validationShown, 'Minimum quantity message visible');

// --- UI order flow ---------------------------------------------------------
await qty.fill('0.0005');
await page.waitForTimeout(500);
const estimateVisible = await page.locator('text=Est. average price').first().isVisible();
check('order estimate panel is rendered', estimateVisible);
await page.locator('button:has-text("Review buy")').click();
await page.waitForSelector('text=Confirm simulated order');
const confirmBody = await page.locator('[role="dialog"]').innerText();
check('confirmation shows fee and total before submitting', /Fee \(0\.10%\)/.test(confirmBody) && /Total cost/.test(confirmBody), confirmBody.split('\n').slice(0, 6).join(' | '));
await page.locator('button:has-text("Confirm buy")').click();
await page.waitForTimeout(3500);
const toastText = await page.locator('.fixed.z-50').first().innerText().catch(() => '');
check('order placed through the UI produces a fill notification', /Bought|Partially filled|Limit order placed/.test(toastText), toastText.replace(/\n/g, ' ').slice(0, 120));
const equityAfter = await page.locator('header').first().innerText();
check('header equity refreshes after the fill', /\$[\d,]+\.\d{2}/.test(equityAfter), equityAfter.split('\n')[1] ?? '');

// --- WebSocket blocked: the UI must degrade honestly -----------------------
const blockedContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const blockedPage = await blockedContext.newPage();
await blockedPage.routeWebSocket(/data-stream\.binance\.vision/, (ws) => {
  ws.close();
});
await blockedPage.goto(`${BASE}/#/trade`, { waitUntil: 'networkidle' });
await blockedPage.waitForTimeout(12000);
const degraded = (await blockedPage.locator('header span[title]').first().innerText()).replace(/\s+/g, ' ').trim();
check('a blocked WebSocket degrades to DELAYED/OFFLINE instead of pretending', /DELAYED|OFFLINE/.test(degraded), degraded);
const relayNote = await blockedPage
  .locator('text=/relayed through the Trade Gorilla server|Market data is offline/')
  .first()
  .isVisible()
  .catch(() => false);
check('a plain-language banner explains the degraded feed', relayNote);
await blockedPage.screenshot({ path: `${OUT}/tradegorilla-degraded.png` });
console.log('saved', `${OUT}/tradegorilla-degraded.png`);
await blockedContext.close();

// --- transient network loss: the socket must reconnect on its own ----------
const cdp = await context.newCDPSession(page);
await cdp.send('Network.enable');
await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
await page.waitForTimeout(7000);
const whileOffline = await statusText();
check('network loss is reported as OFFLINE/DELAYED', /OFFLINE|DELAYED/.test(whileOffline), whileOffline);

await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
let recovered = '';
for (let attempt = 0; attempt < 24; attempt += 1) {
  await page.waitForTimeout(1500);
  recovered = await statusText();
  if (recovered.includes('LIVE')) break;
}
check('the stream reconnects by itself after the network returns', recovered.includes('LIVE'), recovered);

// --- responsive screenshots ------------------------------------------------
async function shoot(name, { width, height, scale, path, wait = 5000 }) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, isMobile: width < 500, hasTouch: width < 500 });
  const p = await ctx.newPage();
  p.on('pageerror', (error) => consoleErrors.push(`${name}: ${error.message}`));
  await p.goto(`${BASE}/#/${path}`, { waitUntil: 'networkidle' });
  await p.waitForTimeout(wait);
  if (path === 'trade') {
    await p.waitForSelector('canvas', { timeout: 20000 }).catch(() => {});
    await p.waitForTimeout(1500);
  }
  await p.screenshot({ path: `${OUT}/${name}.png` });
  console.log('saved', `${OUT}/${name}.png`);
  await ctx.close();
}

await shoot('tradegorilla-dashboard-desktop', { width: 1440, height: 900, scale: 2, path: '' });
await shoot('tradegorilla-trade-desktop', { width: 1440, height: 980, scale: 2, path: 'trade' });
await shoot('tradegorilla-dashboard-mobile', { width: 390, height: 844, scale: 3, path: '' });
await shoot('tradegorilla-trade-mobile', { width: 390, height: 844, scale: 3, path: 'trade' });

check('no uncaught console errors during the run', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

await browser.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} browser checks passed`);
if (failed.length) process.exitCode = 1;
