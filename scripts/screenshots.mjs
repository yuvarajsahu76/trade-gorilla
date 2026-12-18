/**
 * Captures the dashboard and trade screen at desktop and phone widths.
 * Usage: node scripts/screenshots.mjs [baseUrl] [outDir]
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = process.argv[2] ?? process.env.TRADE_GORILLA_URL ?? 'http://127.0.0.1:8787';
const OUT = process.argv[3] ?? '/downloads';
mkdirSync(OUT, { recursive: true });

const errors = [];

const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });

async function shoot(name, { width, height, scale = 2, path, wait = 4500 }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, isMobile: width < 500, hasTouch: width < 500 });
  const page = await context.newPage();
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${name}: ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`${name}: ${error.message}`));
  await page.goto(`${BASE}/#/${path}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(wait);
  // make sure the chart canvas has painted before capturing the trade screen
  if (path === 'trade') {
    await page.waitForSelector('canvas', { timeout: 20000 }).catch(() => errors.push(`${name}: no chart canvas`));
    await page.waitForTimeout(1200);
  }
  const file = `${OUT}/${name}.png`;
  await page.screenshot({ path: file, fullPage: false });
  console.log('saved', file);
  await context.close();
}

await shoot('tradegorilla-dashboard-desktop', { width: 1440, height: 900, path: '' });
await shoot('tradegorilla-trade-desktop', { width: 1440, height: 980, path: 'trade' });
await shoot('tradegorilla-dashboard-mobile', { width: 390, height: 844, scale: 3, path: '' });
await shoot('tradegorilla-trade-mobile', { width: 390, height: 844, scale: 3, path: 'trade' });

await browser.close();

if (errors.length) {
  console.log('--- page errors ---');
  for (const error of errors) console.log(error);
  process.exitCode = 0;
} else {
  console.log('no console errors');
}
