/**
 * Seeds the local paper account with a few real, market-data-driven orders so the
 * UI has genuine fills to show (used for screenshots and manual QA).
 * Nothing here invents a price: every fill comes from the live Binance book.
 */
const BASE = process.env.TRADE_GORILLA_URL ?? 'http://127.0.0.1:8787';

async function json(path, init) {
  const response = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${path} -> ${response.status} ${JSON.stringify(body)}`);
  return body;
}

const roundToStep = (qty, step) => {
  const s = Number(step);
  return (Math.floor(qty / s) * s).toFixed(step.split('.')[1]?.length ?? 0);
};

const bootstrap = await json('/api/bootstrap');
const tickers = (await json('/api/ticker')).tickers;
const priceOf = (symbol) => Number(tickers.find((t) => t.symbol === symbol)?.lastPrice ?? 0);

const targets = [
  { symbol: 'BTCUSDT', usd: 2400 },
  { symbol: 'ETHUSDT', usd: 1800 },
  { symbol: 'SOLUSDT', usd: 900 },
];

console.log('starting balance', bootstrap.summary.equity);

for (const target of targets) {
  const meta = bootstrap.symbols.find((s) => s.symbol === target.symbol);
  if (!meta) {
    console.log('skip (no meta)', target.symbol);
    continue;
  }
  const price = priceOf(target.symbol);
  const qty = roundToStep(target.usd / price, meta.stepSize);
  const order = await json('/api/orders', {
    method: 'POST',
    body: JSON.stringify({
      clientOrderId: `seed-${target.symbol}-${Date.now()}`,
      symbol: target.symbol,
      side: 'BUY',
      type: 'MARKET',
      quantity: qty,
    }),
  });
  console.log('market buy', target.symbol, qty, '->', order.order.status, order.order.avgFillPrice, 'fee', order.order.feePaid);
}

// One partial sell so realised P&L and the sell path are visible with real fees.
const btc = (await json('/api/bootstrap')).holdings.find((h) => h.symbol === 'BTCUSDT');
if (btc) {
  const meta = bootstrap.symbols.find((s) => s.symbol === 'BTCUSDT');
  const qty = roundToStep(Number(btc.quantity) * 0.35, meta.stepSize);
  if (Number(qty) > 0) {
    const sell = await json('/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        clientOrderId: `seed-sell-${Date.now()}`,
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'MARKET',
        quantity: qty,
      }),
    });
    console.log('market sell BTCUSDT', qty, '->', sell.order.status, sell.order.avgFillPrice, 'realised', sell.summary.realizedPnl);
  }
}

// A resting limit buy well below the market: demonstrates reservations and open orders.
const btcPrice = priceOf('BTCUSDT');
const btcMeta = bootstrap.symbols.find((s) => s.symbol === 'BTCUSDT');
const limitPrice = (Math.floor((btcPrice * 0.96) / Number(btcMeta.tickSize)) * Number(btcMeta.tickSize)).toFixed(btcMeta.quotePrecision);
const limit = await json('/api/orders', {
  method: 'POST',
  body: JSON.stringify({
    clientOrderId: `seed-limit-${Date.now()}`,
    symbol: 'BTCUSDT',
    side: 'BUY',
    type: 'LIMIT',
    quantity: roundToStep(1200 / Number(limitPrice), btcMeta.stepSize),
    price: limitPrice,
  }),
});
console.log('limit buy', limitPrice, '->', limit.order.status, 'reserved', limit.order.lockedAmount);

const final = await json('/api/bootstrap');
console.log('final summary', final.summary);
console.log('open orders', final.openOrders.length, 'fills', final.recentExecutions.length);
