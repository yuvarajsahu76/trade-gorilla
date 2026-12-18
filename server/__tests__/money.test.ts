import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ceilDiv,
  DecimalError,
  div,
  formatDecimal,
  mul,
  mulBpsCeil,
  mulBpsFloor,
  parseDecimal,
  roundDiv,
} from '../../shared/money.ts';

test('parse and format round-trip at 8 decimal places', () => {
  assert.equal(parseDecimal('0.00000001'), 1n);
  assert.equal(parseDecimal('1'), 100000000n);
  assert.equal(parseDecimal('-1.5'), -150000000n);
  assert.equal(parseDecimal('.5'), 50000000n);
  assert.equal(formatDecimal(1n), '0.00000001');
  assert.equal(formatDecimal(100000000n), '1');
  assert.equal(formatDecimal(-150000000n), '-1.5');
  assert.equal(formatDecimal(0n), '0');
});

test('parse rejects more than 8 decimal places instead of silently rounding', () => {
  assert.throws(() => parseDecimal('0.000000001'), DecimalError);
  // trailing zeros beyond the scale are harmless
  assert.equal(parseDecimal('1.500000000'), 150000000n);
});

test('parse rejects junk', () => {
  for (const bad of ['', 'abc', '1.2.3', '1e5', '--1', ' ']) {
    assert.throws(() => parseDecimal(bad), DecimalError, `should reject ${JSON.stringify(bad)}`);
  }
});

test('rounding is half away from zero and never drifts', () => {
  assert.equal(roundDiv(5n, 10n), 1n);
  assert.equal(roundDiv(4n, 10n), 0n);
  assert.equal(roundDiv(-5n, 10n), -1n);
  assert.equal(roundDiv(-4n, 10n), 0n);
  assert.equal(ceilDiv(11n, 10n), 2n);
  assert.equal(ceilDiv(-11n, 10n), -2n);
});

test('multiplication and division keep 8 decimal precision', () => {
  // 0.1 BTC * 45,000.00 USDT = 4,500.00 USDT
  assert.equal(mul(parseDecimal('0.1'), parseDecimal('45000')), parseDecimal('4500'));
  // 1000 / 3 keeps 8 dp rather than becoming a float
  assert.equal(div(parseDecimal('1000'), parseDecimal('3')), parseDecimal('333.33333333'));
});

test('fee maths: 0.10% of 1000 USDT is exactly 1 USDT', () => {
  assert.equal(mulBpsCeil(parseDecimal('1000'), 10), parseDecimal('1'));
  assert.equal(mulBpsCeil(parseDecimal('50'), 10), parseDecimal('0.05'));
  assert.equal(mulBpsCeil(parseDecimal('4500'), 10), parseDecimal('4.5'));
  // 1 USDT at 0.10% is 0.001, exactly
  assert.equal(mulBpsCeil(parseDecimal('1'), 10), parseDecimal('0.001'));
});

test('fee rounding always goes in the exchange favour at the 8th decimal', () => {
  // 0.00000001 * 0.10% = 0.00000000001 -> rounds up to one unit
  assert.equal(mulBpsCeil(1n, 10), 1n);
  assert.equal(mulBpsFloor(1n, 10), 0n);
});

test('formatting with grouping and fixed decimals', () => {
  assert.equal(formatDecimal(parseDecimal('1234567.5'), { group: true, maxDecimals: 2 }), '1,234,567.5');
  assert.equal(formatDecimal(parseDecimal('1'), { minDecimals: 2, maxDecimals: 2 }), '1.00');
  assert.equal(formatDecimal(parseDecimal('0.123456789'.slice(0, 10)), { maxDecimals: 2 }), '0.12');
});
