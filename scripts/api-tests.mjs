/**
 * End-to-end API tests against a running Trade Gorilla server using real Binance data.
 * Usage: node scripts/api-tests.mjs [baseUrl]
 */
const BASE = process.argv[2] ?? process.env.TRADE_GORILLA_URL ?? 'http://127.0.0.1:8787';

const S = 100000000n;
const units = (value) => {
  const text = String(value ?? '0').trim();
  const negative = text.startsWith('-');
  const [int = '0', frac = ''] = text.replace(/^[+-]/, '').split('.');
  const v = BigInt(int || '0') * S + BigInt((frac + '00000000').slice(0, 8));
  return negative ? -v : v;
};
const feeOf = (notional, bps) => (notional * BigInt(bps) + 9999n) / 10000n;
const abs = (v) => (v < 0n ? -v : v);

const results = [];
function check(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

async function call(path, init) {
  const response = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}

const post = (path, payload) => call(path, { method: 'POST', body: JSON.stringify(payload) });
const id = (label) => `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

// 1. health + symbols
const health = await call('/api/health');
check('health reports Binance reachable', health.status === 200 && health.body?.binance?.rest === true, JSON.stringify(health.body?.binance));
check('exchangeInfo yields USDT spot pairs', (health.body?.symbols ?? 0) > 100, `${health.body?.symbols} pairs`);

const boot = await call('/api/bootstrap');
const symbols = boot.body.symbols;
const btc = symbols.find((s) => s.symbol === 'BTCUSDT');
check('BTCUSDT is a validated trading pair', Boolean(btc), btc ? `step ${btc.stepSize}, tick ${btc.tickSize}, minNotional ${btc.minNotional}` : 'missing');

const tickers = (await call('/api/ticker')).body.tickers;
const btcTicker = Number(tickers.find((t) => t.symbol === 'BTCUSDT')?.lastPrice ?? 0);
check('live BTCUSDT price available', btcTicker > 0, `${btcTicker}`);

// 2. reset to a known state
await post('/api/account/reset', { initialBalance: '10000', feeBps: 10, slippageBps: 0 });

// 3. market buy: fill price must be real, fee must match 0.10% rounded up
const buyQty = '0.005';
const buy = await post('/api/orders', { clientOrderId: id('buy'), symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: buyQty });
check('market buy fills', buy.status === 201 && buy.body.order.status === 'FILLED', buy.body?.order?.status);
const exec = buy.body.executions[0];
const fillPrice = Number(exec.price);
check('fill price is within 1% of the live ticker', Math.abs(fillPrice - btcTicker) / btcTicker < 0.01, `fill ${fillPrice} vs ticker ${btcTicker}`);
const notional = units(exec.quoteNotional);
const expectedFee = feeOf(notional, 10);
check('fee equals 0.10% of notional, rounded up at the 8th decimal', units(exec.fee) === expectedFee, `fee ${exec.fee} expected ${expectedFee}`);
check('cash decreased by notional + fee', units(buy.body.account.usdtFree) === units('10000') - notional - units(exec.fee), buy.body.account.usdtFree);
check('holding cost basis includes the fee', Number(buy.body.holdings[0]?.avgCost) > fillPrice, `avg ${buy.body.holdings[0]?.avgCost} vs fill ${fillPrice}`);

// 4. duplicate submission is idempotent
const dupId = id('dup');
const first = await post('/api/orders', { clientOrderId: dupId, symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: '0.001' });
const before = (await call('/api/bootstrap')).body;
const second = await post('/api/orders', { clientOrderId: dupId, symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: '0.001' });
const after = (await call('/api/bootstrap')).body;
check('duplicate submit returns the original order', second.body?.duplicate === true && second.body.order.id === first.body.order.id, second.body?.order?.id);
check('duplicate submit does not move the balance', before.account.usdtFree === after.account.usdtFree, `${before.account.usdtFree} -> ${after.account.usdtFree}`);

// 5. invalid quantities are rejected without touching the ledger
const below = await post('/api/orders', { clientOrderId: id('below'), symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: '0.000001' });
check('quantity below minimum is rejected', below.status === 400 && below.body.code === 'BELOW_MIN_QTY', below.body?.message);
const step = await post('/api/orders', { clientOrderId: id('step'), symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: '0.000015' });
check('quantity off the step grid is rejected', step.status === 400 && step.body.code === 'STEP_SIZE', step.body?.message);
const tick = await post('/api/orders', { clientOrderId: id('tick'), symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', quantity: '0.001', price: '100.001' });
check('limit price off the tick grid is rejected', tick.status === 400 && tick.body.code === 'TICK_SIZE', tick.body?.message);

// 6. insufficient balance and holdings
const huge = await post('/api/orders', { clientOrderId: id('huge'), symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: '1' });
check('order larger than the balance is rejected', huge.status === 400 && huge.body.code === 'INSUFFICIENT_BALANCE', huge.body?.message);
const oversell = await post('/api/orders', { clientOrderId: id('over'), symbol: 'BTCUSDT', side: 'SELL', type: 'MARKET', quantity: '5' });
check('selling more than held is rejected', oversell.status === 400 && oversell.body.code === 'INSUFFICIENT_HOLDINGS', oversell.body?.message);

const orders = (await call('/api/orders?status=all')).body.orders;
check('rejections are recorded as audit rows', orders.some((o) => o.status === 'REJECTED'), `${orders.filter((o) => o.status === 'REJECTED').length} rejected`);

// 7. resting limit order reserves, then cancel releases exactly
const snap = (await call('/api/bootstrap')).body;
const freeBefore = units(snap.account.usdtFree);
const limitPrice = (Math.floor(btcTicker * 0.5 / Number(btc.tickSize)) * Number(btc.tickSize)).toFixed(btc.quotePrecision);
const limitQty = '0.01';
const limit = await post('/api/orders', { clientOrderId: id('limit'), symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', quantity: limitQty, price: limitPrice });
const reserve = units(limit.body.order.lockedAmount);
check('limit buy rests instead of filling', limit.body.order.status === 'NEW', `${limit.body.order.status} @ ${limitPrice}`);
check(
  'reservation equals quantity x price plus fee',
  reserve === units(limitQty) * units(limitPrice) / S + feeOf(units(limitQty) * units(limitPrice) / S, 10),
  `reserved ${limit.body.order.lockedAmount}`,
);
check('reserved funds left the free balance', units(limit.body.account.usdtFree) === freeBefore - reserve, limit.body.account.usdtFree);
const canceled = await post(`/api/orders/${limit.body.order.id}/cancel`, {});
check('cancel succeeds', canceled.body?.order?.status === 'CANCELED', canceled.body?.order?.status);
check('cancel releases the reservation exactly', units(canceled.body.account.usdtFree) === freeBefore && units(canceled.body.account.usdtLocked) === 0n, `${canceled.body.account.usdtFree} free / ${canceled.body.account.usdtLocked} locked`);

// 8. partial fill: find a thin pair where 2x the touch is affordable
const lowVolume = tickers
  .filter((t) => t.symbol.endsWith('USDT') && symbols.some((s) => s.symbol === t.symbol))
  .sort((a, b) => Number(a.quoteVolume) - Number(b.quoteVolume))
  .slice(0, 40);

let partialTested = false;
for (const candidate of lowVolume) {
  const meta = symbols.find((s) => s.symbol === candidate.symbol);
  const depth = await call(`/api/market/depth?symbol=${candidate.symbol}&limit=5`);
  if (!depth.body?.asks?.length) continue;
  const touchPrice = Number(depth.body.asks[0][0]);
  const touchQty = Number(depth.body.asks[0][1]);
  const touchValue = touchPrice * touchQty;
  if (touchValue < 1 || touchValue > 60) continue;
  const qty = (touchQty * 2).toFixed(meta.basePrecision);
  if (Number(qty) * touchPrice > 9000) continue;
  const price = (touchPrice * 1.001).toFixed(meta.quotePrecision);
  const attempt = await post('/api/orders', { clientOrderId: id('partial'), symbol: candidate.symbol, side: 'BUY', type: 'LIMIT', quantity: qty, price });
  const order = attempt.body?.order;
  if (!order || order.status === 'REJECTED') continue;
  partialTested = true;
  check(
    `thin-book limit buy on ${candidate.symbol} fills at least the first level`,
    ['FILLED', 'PARTIALLY_FILLED'].includes(order.status) && Number(order.filledQuantity) > 0,
    `${order.status}: filled ${order.filledQuantity} of ${order.quantity} (touch ${touchQty} @ ${touchPrice})`,
  );
  const fills = attempt.body.executions ?? [];
  check('every fill has its own execution row with a matching fee', fills.length > 0 && fills.every((e) => units(e.fee) === feeOf(units(e.quoteNotional), 10)), `${fills.length} fills`);
  if (order.status === 'PARTIALLY_FILLED') {
    check('partial remainder stays reserved until cancel', units(order.lockedAmount) > 0n, `locked ${order.lockedAmount}`);
    const canceledPartial = await post(`/api/orders/${order.id}/cancel`, {});
    check('cancelling a partially filled order releases the remainder', canceledPartial.body?.order?.status === 'CANCELED', canceledPartial.body?.order?.status);
  }
  break;
}
check('a thin-book limit order scenario was exercised', partialTested, partialTested ? 'yes' : 'no suitable thin pair found');

// 9. P&L consistency: equity must equal cash + mark-to-market holdings
const final = (await call('/api/bootstrap')).body;
const cash = units(final.account.usdtFree) + units(final.account.usdtLocked);
let invested = 0n;
let unrealized = 0n;
for (const holding of final.holdings) {
  const qty = units(holding.quantity);
  const mark = units(holding.markPrice ?? holding.avgCost);
  invested += (qty * mark) / S;
  unrealized += (qty * (mark - units(holding.avgCost))) / S;
}
check('equity equals cash plus holdings at mark price', units(final.summary.equity) === cash + invested, `${final.summary.equity} vs ${Number(cash + invested) / 1e8}`);
check('unrealized P&L equals sum of holding mark-to-market', units(final.summary.unrealizedPnl) === unrealized, `${final.summary.unrealizedPnl} vs ${Number(unrealized) / 1e8}`);
check('total P&L equals equity minus initial balance', units(final.summary.totalPnl) === units(final.summary.equity) - units('10000'), final.summary.totalPnl);

// 10. reset
const reset = await post('/api/account/reset', { initialBalance: '10000', feeBps: 10, slippageBps: 0 });
check('reset restores the initial balance and clears state', reset.body.account.usdtFree === '10000' && reset.body.holdings.length === 0, reset.body.account.usdtFree);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) {
  console.log('failed:', failed.map((f) => f.name).join('; '));
  process.exitCode = 1;
}
