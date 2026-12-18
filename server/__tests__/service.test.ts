import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../db.ts';
import { ApiError, TradingService, type MarketData } from '../service.ts';
import type { BookSnapshot, SymbolMeta } from '../../shared/types.ts';

const BTC: SymbolMeta = {
  symbol: 'BTCUSDT',
  baseAsset: 'BTC',
  quoteAsset: 'USDT',
  tickSize: '0.01',
  stepSize: '0.00001',
  minQty: '0.00001',
  maxQty: '9000',
  minNotional: '5',
  basePrecision: 5,
  quotePrecision: 2,
};

class FakeMarket implements MarketData {
  books = new Map<string, BookSnapshot>();
  prices = new Map<string, string>();
  metas: SymbolMeta[] = [BTC];

  setBook(symbol: string, bids: [string, string][], asks: [string, string][]) {
    this.books.set(symbol, {
      symbol,
      bids: bids.map(([price, qty]) => ({ price, qty })),
      asks: asks.map(([price, qty]) => ({ price, qty })),
      fetchedAt: Date.now(),
    });
  }

  async getSymbols() {
    return this.metas;
  }

  async getSymbolMeta(symbol: string) {
    return this.metas.find((m) => m.symbol === symbol) ?? null;
  }

  async getDepth(symbol: string) {
    const book = this.books.get(symbol);
    if (!book) throw new Error(`no order book for ${symbol}`);
    return book;
  }

  async getPrices(symbols: string[]) {
    const out = new Map<string, string>();
    for (const symbol of symbols) {
      const price = this.prices.get(symbol);
      if (price) out.set(symbol, price);
    }
    return out;
  }
}

function setup(options: { feeBps?: number; slippageBps?: number; initialBalance?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'trade-gorilla-test-'));
  const store = new Store(join(dir, 'test.db'));
  const market = new FakeMarket();
  const service = new TradingService(store, {
    initialBalance: options.initialBalance ?? '10000',
    feeBps: options.feeBps ?? 10,
    slippageBps: options.slippageBps ?? 0,
    tz: 'Asia/Kolkata',
    mode: 'local',
    authMode: 'local',
    market,
  });
  return { store, market, service, userId: 'user-1' };
}

const order = (overrides: Record<string, unknown> = {}) => ({
  symbol: 'BTCUSDT',
  side: 'BUY',
  type: 'MARKET',
  quantity: '0.5',
  clientOrderId: `c-${Math.random().toString(36).slice(2)}`,
  ...overrides,
});

test('market buy: fee maths, average cost and ledger rows are exact', async () => {
  const { service, market, store, userId } = setup();
  market.setBook('BTCUSDT', [['99', '5']], [['100', '5']]);
  const result = await service.placeOrder(userId, order());

  assert.equal(result.order.status, 'FILLED');
  assert.equal(result.order.filledQuantity, '0.5');
  assert.equal(result.order.quoteNotional, '50');
  assert.equal(result.order.feePaid, '0.05');
  assert.equal(result.order.avgFillPrice, '100');
  assert.equal(result.account.usdtFree, '9949.95');

  const holding = result.holdings[0];
  assert.equal(holding.quantity, '0.5');
  // (50 + 0.05) / 0.5 = 100.10
  assert.equal(holding.avgCost, '100.1');

  const account = service.account(userId);
  const tx = store.transactions(account.id, 10).filter((t) => t.type !== 'RESET');
  assert.equal(tx.length, 3);
  const types = tx.map((t) => `${t.type}:${t.asset}`).sort();
  assert.deepEqual(types, ['FEE:USDT', 'TRADE_BUY:BTC', 'TRADE_BUY:USDT']);
  const feeRow = tx.find((t) => t.type === 'FEE')!;
  assert.equal(feeRow.amount, '-0.05');
  assert.equal(feeRow.balance_after, '9949.95');
});

test('market sell realises P&L net of both fees', async () => {
  const { service, market, userId } = setup();
  market.setBook('BTCUSDT', [['99', '5']], [['100', '5']]);
  await service.placeOrder(userId, order({ quantity: '0.5' }));

  market.setBook('BTCUSDT', [['110', '5']], [['111', '5']]);
  market.prices.set('BTCUSDT', '110');
  const sell = await service.placeOrder(userId, order({ side: 'SELL', quantity: '0.5' }));

  assert.equal(sell.order.status, 'FILLED');
  // 0.5 * 110 = 55, fee 0.055, net 54.945
  assert.equal(sell.account.usdtFree, '10004.895');
  // 54.945 - 50.05 = 4.895
  assert.equal(sell.summary.realizedPnl, '4.895');
  assert.equal(sell.summary.totalPnl, '4.895');
  assert.equal(sell.holdings.length, 0);
});

test('insufficient balance is rejected and leaves an audit row', async () => {
  const { service, market, store, userId } = setup();
  market.setBook('BTCUSDT', [['99', '1000']], [['100', '1000']]);
  await assert.rejects(
    () => service.placeOrder(userId, order({ quantity: '100' })),
    (error: unknown) => error instanceof ApiError && error.code === 'INSUFFICIENT_BALANCE',
  );
  const account = service.account(userId);
  assert.equal(account.usdt_free, '10000');
  const orders = store.orders(account.id);
  assert.equal(orders.length, 1);
  assert.equal(orders[0].status, 'REJECTED');
  assert.match(orders[0].reject_reason ?? '', /INSUFFICIENT_BALANCE/);
});

test('invalid quantities and prices never reach the ledger', async () => {
  const { service, market, store, userId } = setup();
  market.setBook('BTCUSDT', [['99', '5']], [['100', '5']]);
  const cases: [Record<string, unknown>, string][] = [
    [{ quantity: '0.000001' }, 'BELOW_MIN_QTY'],
    [{ quantity: '0.000015' }, 'STEP_SIZE'],
    [{ quantity: '0' }, 'INVALID_QUANTITY'],
    [{ quantity: 'abc' }, 'INVALID_QUANTITY'],
    [{ type: 'LIMIT', price: '90.001' }, 'TICK_SIZE'],
    [{ type: 'LIMIT', price: '90' , quantity: '0.00001' }, 'MIN_NOTIONAL'],
  ];
  for (const [patch, code] of cases) {
    await assert.rejects(
      () => service.placeOrder(userId, order(patch)),
      (error: unknown) => error instanceof ApiError && error.code === code,
      `expected ${code}`,
    );
  }
  const account = service.account(userId);
  assert.equal(store.orders(account.id).length, 0);
});

test('duplicate clientOrderId is idempotent: one fill, one balance change', async () => {
  const { service, market, store, userId } = setup();
  market.setBook('BTCUSDT', [['99', '5']], [['100', '5']]);
  const payload = order({ clientOrderId: 'fixed-id-1' });
  const first = await service.placeOrder(userId, payload);
  const second = await service.placeOrder(userId, payload);

  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(second.order.id, first.order.id);
  assert.equal(second.account.usdtFree, '9949.95');
  const account = service.account(userId);
  assert.equal(store.executions(account.id, 10).length, 1);
  assert.equal(store.orders(account.id).length, 1);
});

test('limit buy reserves funds, fills against the book and releases the remainder', async () => {
  const { service, market, store, userId } = setup();
  market.setBook('BTCUSDT', [['99', '5']], [['100', '5']]);

  const placed = await service.placeOrder(userId, order({ type: 'LIMIT', quantity: '0.5', price: '90' }));
  assert.equal(placed.order.status, 'NEW');
  assert.equal(placed.order.lockedAmount, '45.045');
  assert.equal(placed.account.usdtFree, '9954.955');
  assert.equal(placed.account.usdtLocked, '45.045');

  // The book moves through the limit price.
  market.setBook('BTCUSDT', [['99', '5']], [['89', '0.2'], ['90', '0.3']]);
  const matched = await service.matchOpenOrders();
  assert.ok(matched >= 2);

  const account = service.account(userId);
  assert.equal(account.usdt_locked, '0');
  // 17.80 + 27.00 notional, fees 0.0178 + 0.027
  assert.equal(account.usdt_free, '9955.1552');
  const open = store.openOrders(account.id);
  assert.equal(open.length, 0);
  const holding = store.holding(account.id, 'BTC')!;
  assert.equal(holding.quantity, '0.5');
  assert.equal(holding.avg_cost, '89.6896');
  assert.equal(holding.locked_quantity, '0');
});

test('partial fill keeps the rest reserved, and cancelling releases it', async () => {
  const { service, market, store, userId } = setup();
  market.setBook('BTCUSDT', [['99', '5']], [['100', '5']]);
  const placed = await service.placeOrder(userId, order({ type: 'LIMIT', quantity: '0.5', price: '90' }));

  market.setBook('BTCUSDT', [['99', '5']], [['89', '0.2']]);
  await service.matchOpenOrders();

  const partial = store.orderByIdAny(placed.order.id)!;
  assert.equal(partial.status, 'PARTIALLY_FILLED');
  assert.equal(partial.filled_quantity, '0.2');
  // Remaining 0.3 at 90 plus fee = 27.027
  assert.equal(partial.locked_amount, '27.027');

  const canceled = await service.cancelOrder(userId, placed.order.id);
  assert.equal(canceled.order.status, 'CANCELED');
  const account = service.account(userId);
  assert.equal(account.usdt_locked, '0');
  // Paid 17.80 + 0.0178 for the fill, everything else came back.
  assert.equal(account.usdt_free, '9982.1822');
  const holding = store.holding(account.id, 'BTC')!;
  assert.equal(holding.quantity, '0.2');
});

test('selling more than you hold is rejected', async () => {
  const { service, market, userId } = setup();
  market.setBook('BTCUSDT', [['99', '5']], [['100', '5']]);
  await assert.rejects(
    () => service.placeOrder(userId, order({ side: 'SELL', quantity: '0.5' })),
    (error: unknown) => error instanceof ApiError && error.code === 'INSUFFICIENT_HOLDINGS',
  );
});

test('held quantity reserved by a limit sell cannot be sold twice', async () => {
  const { service, market, userId } = setup();
  market.setBook('BTCUSDT', [['99', '5']], [['100', '5']]);
  await service.placeOrder(userId, order({ quantity: '0.5' }));
  const reserved = await service.placeOrder(userId, order({ side: 'SELL', type: 'LIMIT', quantity: '0.5', price: '120' }));
  assert.equal(reserved.order.status, 'NEW');
  await assert.rejects(
    () => service.placeOrder(userId, order({ side: 'SELL', quantity: '0.5' })),
    (error: unknown) => error instanceof ApiError && error.code === 'INSUFFICIENT_HOLDINGS',
  );
});

test('two concurrent buys cannot both spend the same balance', async () => {
  const { service, market, userId } = setup();
  market.setBook('BTCUSDT', [['9990', '5']], [['9990', '5']]);
  const results = await Promise.allSettled([
    service.placeOrder(userId, order({ quantity: '1', clientOrderId: 'concurrent-a' })),
    service.placeOrder(userId, order({ quantity: '1', clientOrderId: 'concurrent-b' })),
  ]);
  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1, 'exactly one order may spend the balance');
  assert.equal(rejected.length, 1);
  const account = service.account(userId);
  assert.equal(account.usdt_free, '0.01');
});

test('P&L figures match a hand-computed case', async () => {
  const { service, market, userId } = setup();
  market.setBook('BTCUSDT', [['44990', '5']], [['45000', '5']]);
  await service.placeOrder(userId, order({ quantity: '0.1' }));
  // 0.1 * 45000 = 4500 notional, fee 4.50, avg cost 45045
  market.prices.set('BTCUSDT', '46000');
  const snap = await service.snapshot(userId);
  assert.equal(snap.summary.equity, '10095.5');
  assert.equal(snap.summary.totalPnl, '95.5');
  assert.equal(snap.summary.todayPnl, '95.5');
  assert.equal(snap.summary.unrealizedPnl, '95.5');
  assert.equal(snap.summary.realizedPnl, '0');
  assert.equal(snap.summary.investedValue, '4600');
  assert.equal(snap.holdings[0].avgCost, '45045');
  assert.equal(snap.holdings[0].markPrice, '46000');
});

test('configured fee and slippage change the simulated fill', async () => {
  const { service, market, userId } = setup({ feeBps: 20, slippageBps: 10 });
  market.setBook('BTCUSDT', [['44990', '5']], [['45000', '5']]);
  const result = await service.placeOrder(userId, order({ quantity: '0.1' }));
  // 45000 * (1 + 0.0010) = 45045
  assert.equal(result.order.avgFillPrice, '45045');
  // 4504.50 notional at 0.20% = 9.009
  assert.equal(result.order.feePaid, '9.009');
});

test('a marketable limit order fills immediately at the book price', async () => {
  const { service, market, userId } = setup();
  market.setBook('BTCUSDT', [['99', '5']], [['100', '5']]);
  const result = await service.placeOrder(userId, order({ type: 'LIMIT', quantity: '0.5', price: '101' }));
  assert.equal(result.order.status, 'FILLED');
  assert.equal(result.order.avgFillPrice, '100');
});

test('no liquidity is rejected honestly instead of inventing a price', async () => {
  const { service, market, userId } = setup();
  market.setBook('BTCUSDT', [], []);
  await assert.rejects(
    () => service.placeOrder(userId, order()),
    (error: unknown) => error instanceof ApiError && error.code === 'NO_LIQUIDITY',
  );
});

test('market data outage blocks orders rather than filling on stale data', async () => {
  const { service, userId } = setup();
  await assert.rejects(
    () => service.placeOrder(userId, order()),
    (error: unknown) => error instanceof ApiError && error.code === 'MARKET_DATA_UNAVAILABLE',
  );
});

test('thin book fills what exists and expires the remainder', async () => {
  const { service, market, store, userId } = setup();
  market.setBook('BTCUSDT', [['99', '5']], [['100', '0.3']]);
  const result = await service.placeOrder(userId, order({ quantity: '1' }));
  assert.equal(result.order.status, 'EXPIRED');
  assert.equal(result.order.filledQuantity, '0.3');
  assert.match(result.warnings.join(' '), /liquidity/);
  const account = service.account(userId);
  assert.equal(account.usdt_free, '9969.97');
  assert.equal(store.executions(account.id, 10).length, 1);
});

test('reset clears orders and holdings and re-funds the account', async () => {
  const { service, market, store, userId } = setup();
  market.setBook('BTCUSDT', [['99', '5']], [['100', '5']]);
  await service.placeOrder(userId, order());
  const reset = await service.resetAccount(userId, { initialBalance: '5000', feeBps: 5, slippageBps: 0 });
  assert.equal(reset.account.usdtFree, '5000');
  assert.equal(reset.account.feeBps, 5);
  assert.equal(reset.holdings.length, 0);
  const account = service.account(userId);
  assert.equal(store.orders(account.id).length, 0);
  assert.equal(store.transactions(account.id, 5)[0].type, 'RESET');
});

test('unpriced holdings are valued at cost and flagged, never at a made-up price', async () => {
  const { service, market, userId } = setup();
  market.setBook('BTCUSDT', [['99', '5']], [['100', '5']]);
  await service.placeOrder(userId, order());
  const snap = await service.snapshot(userId);
  assert.deepEqual(snap.summary.unpricedSymbols, ['BTCUSDT']);
  assert.equal(snap.holdings[0].markPrice, null);
  assert.equal(snap.holdings[0].priceStale, true);
  // valued at cost basis (which already contains the fee), so the purchase itself does not move equity
  assert.equal(snap.summary.equity, '10000');
});
