import test from 'node:test';
import assert from 'node:assert/strict';
import { averagePrice, planFills, reservationForLimitBuy, validateNotional, validatePrice, validateQuantity } from '../../shared/engine.ts';
import { formatDecimal, parseDecimal } from '../../shared/money.ts';
import type { SymbolMeta } from '../../shared/types.ts';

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

const book = (bids: [string, string][], asks: [string, string][]) => ({
  bids: bids.map(([price, qty]) => ({ price: parseDecimal(price), qty: parseDecimal(qty) })),
  asks: asks.map(([price, qty]) => ({ price: parseDecimal(price), qty: parseDecimal(qty) })),
});

test('market buy walks asks cheapest-first and produces a VWAP', () => {
  const plan = planFills({
    side: 'BUY',
    quantity: parseDecimal('2'),
    book: book([['99', '5']], [['101', '2'], ['100', '1']]),
    feeBps: 10,
    slippageBps: 0,
  });
  assert.equal(plan.fills.length, 2);
  assert.equal(formatDecimal(plan.fills[0].price), '100');
  assert.equal(formatDecimal(plan.notional), '201');
  assert.equal(formatDecimal(plan.fee), '0.201');
  assert.equal(formatDecimal(averagePrice(plan)!), '100.5');
  assert.equal(plan.remaining, 0n);
});

test('market sell walks bids highest-first', () => {
  const plan = planFills({
    side: 'SELL',
    quantity: parseDecimal('1.5'),
    book: book([['99', '1'], ['100', '1']], [['101', '5']]),
    feeBps: 10,
    slippageBps: 0,
  });
  assert.equal(formatDecimal(plan.fills[0].price), '100');
  assert.equal(formatDecimal(plan.fills[1].price), '99');
  assert.equal(formatDecimal(plan.notional), '149.5');
  assert.equal(plan.remaining, 0n);
});

test('a buy never pays above its limit price', () => {
  const plan = planFills({
    side: 'BUY',
    quantity: parseDecimal('3'),
    book: book([], [['100', '1'], ['101', '1'], ['102', '1']]),
    feeBps: 10,
    slippageBps: 0,
    limitPrice: parseDecimal('101'),
  });
  assert.equal(formatDecimal(plan.filledQty), '2');
  assert.equal(formatDecimal(plan.remaining), '1');
  assert.equal(formatDecimal(plan.notional), '201');
});

test('a sell never receives below its limit price', () => {
  const plan = planFills({
    side: 'SELL',
    quantity: parseDecimal('2'),
    book: book([['100', '1'], ['99', '1'], ['98', '1']], []),
    feeBps: 10,
    slippageBps: 0,
    limitPrice: parseDecimal('99'),
  });
  // 100 and 99 are both at or above the limit; 98 is not.
  assert.equal(formatDecimal(plan.filledQty), '2');
  assert.equal(formatDecimal(plan.notional), '199');
});

test('thin books produce a partial fill instead of an invented price', () => {
  const plan = planFills({
    side: 'BUY',
    quantity: parseDecimal('5'),
    book: book([], [['100', '1']]),
    feeBps: 10,
    slippageBps: 0,
  });
  assert.equal(formatDecimal(plan.filledQty), '1');
  assert.equal(plan.exhausted, true);
});

test('slippage is adverse and rounds against the trader', () => {
  const buy = planFills({
    side: 'BUY',
    quantity: parseDecimal('1'),
    book: book([], [['45000', '1']]),
    feeBps: 10,
    slippageBps: 10,
  });
  assert.equal(formatDecimal(buy.fills[0].price), '45045');
  const sell = planFills({
    side: 'SELL',
    quantity: parseDecimal('1'),
    book: book([['45000', '1']], []),
    feeBps: 10,
    slippageBps: 10,
  });
  assert.equal(formatDecimal(sell.fills[0].price), '44955');
});

test('limit buy reservation covers quantity x limit price plus fee', () => {
  assert.equal(formatDecimal(reservationForLimitBuy(parseDecimal('0.5'), parseDecimal('90'), 10)), '45.045');
});

test('quantity validation enforces step size, minimum and maximum', () => {
  assert.equal(validateQuantity(BTC, parseDecimal('0.000001')).ok, false);
  assert.equal((validateQuantity(BTC, parseDecimal('0.000001')) as { code: string }).code, 'BELOW_MIN_QTY');
  assert.equal((validateQuantity(BTC, parseDecimal('0.000015')) as { code: string }).code, 'STEP_SIZE');
  assert.equal((validateQuantity(BTC, parseDecimal('0')) as { code: string }).code, 'INVALID_QUANTITY');
  assert.equal(validateQuantity(BTC, parseDecimal('0.00001')).ok, true);
});

test('price and notional validation', () => {
  assert.equal((validatePrice(BTC, parseDecimal('90.001')) as { code: string }).code, 'TICK_SIZE');
  assert.equal(validatePrice(BTC, parseDecimal('90.01')).ok, true);
  assert.equal((validateNotional(BTC, parseDecimal('0.00001'), parseDecimal('90')) as { code: string }).code, 'MIN_NOTIONAL');
  assert.equal(validateNotional(BTC, parseDecimal('1'), parseDecimal('90')).ok, true);
});
