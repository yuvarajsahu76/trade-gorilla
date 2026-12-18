/**
 * Fixed-point decimal arithmetic on BigInt.
 *
 * Every monetary and quantity value in Trade Gorilla is an integer count of 1e-8
 * units (like satoshis), so no binary floating point ever touches a balance,
 * a fill, a fee or a P&L figure. Binance spot prices, quantities and step sizes
 * all fit inside 8 decimal places.
 */

export const SCALE_DIGITS = 8;
export const SCALE = 10n ** BigInt(SCALE_DIGITS);
export const BPS_DENOMINATOR = 10000n;

export class DecimalError extends Error {}

/** Parse a decimal string (or safe number) into scaled BigInt units. Strict: rejects > 8 dp. */
export function parseDecimal(input: string | number | bigint, scaleDigits = SCALE_DIGITS): bigint {
  if (typeof input === 'bigint') return input * 10n ** BigInt(scaleDigits);
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new DecimalError(`invalid number: ${input}`);
    input = input.toFixed(scaleDigits);
  }
  const text = String(input).trim();
  if (text === '') throw new DecimalError('empty decimal');
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(text)) throw new DecimalError(`invalid decimal: ${text}`);
  const negative = text.startsWith('-');
  const body = text.replace(/^[+-]/, '');
  const [intPart = '0', fracRaw = ''] = body.split('.');
  if (fracRaw.length > scaleDigits) {
    const overflow = fracRaw.slice(scaleDigits);
    if (/[1-9]/.test(overflow)) {
      throw new DecimalError(`more than ${scaleDigits} decimal places: ${text}`);
    }
  }
  const frac = fracRaw.slice(0, scaleDigits).padEnd(scaleDigits, '0');
  const units = BigInt((intPart === '' ? '0' : intPart) + frac);
  return negative ? -units : units;
}

export interface FormatOptions {
  /** Minimum fraction digits to keep (default 0 = trim trailing zeros). */
  minDecimals?: number;
  /** Maximum fraction digits to print (default 8). */
  maxDecimals?: number;
  /** Use thousands separators in the integer part. */
  group?: boolean;
}

/** Format scaled BigInt units as a plain decimal string. */
export function formatDecimal(units: bigint, opts: FormatOptions = {}): string {
  const max = opts.maxDecimals ?? SCALE_DIGITS;
  const min = Math.min(opts.minDecimals ?? 0, max);
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const digits = abs.toString().padStart(SCALE_DIGITS + 1, '0');
  let intPart = digits.slice(0, digits.length - SCALE_DIGITS);
  let frac = digits.slice(digits.length - SCALE_DIGITS);

  if (max < SCALE_DIGITS) {
    const kept = frac.slice(0, max);
    const nextDigit = Number(frac[max] ?? '0');
    let rounded = BigInt((intPart + kept).replace(/^0+(?=\d)/, '') || '0');
    if (nextDigit >= 5) rounded += 1n;
    const roundedText = rounded.toString().padStart(max + 1, '0');
    intPart = roundedText.slice(0, roundedText.length - max);
    frac = roundedText.slice(roundedText.length - max);
  }
  while (frac.length > min && frac.endsWith('0')) frac = frac.slice(0, -1);
  if (opts.group) intPart = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const sign = negative && (intPart !== '0' || /[1-9]/.test(frac)) ? '-' : '';
  return frac.length > 0 ? `${sign}${intPart}.${frac}` : `${sign}${intPart}`;
}

/** Decimal string with a fixed number of fraction digits (no trimming). */
export function toFixedString(units: bigint, decimals: number): string {
  return formatDecimal(units, { minDecimals: decimals, maxDecimals: decimals });
}

export function add(a: bigint, b: bigint): bigint {
  return a + b;
}

export function sub(a: bigint, b: bigint): bigint {
  return a - b;
}

export function min(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

export function max(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}

export function abs(a: bigint): bigint {
  return a < 0n ? -a : a;
}

export function isZero(a: bigint): boolean {
  return a === 0n;
}

export function sign(a: bigint): -1 | 0 | 1 {
  return a < 0n ? -1 : a > 0n ? 1 : 0;
}

/** Divide with half-away-from-zero rounding, never losing the sign. */
export function roundDiv(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new DecimalError('division by zero');
  const negative = (numerator < 0n) !== (denominator < 0n);
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const q = n / d;
  const r = n % d;
  const rounded = r * 2n >= d ? q + 1n : q;
  return negative ? -rounded : rounded;
}

/** Ceiling division (away from zero for negatives handled as magnitude). */
export function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new DecimalError('division by zero');
  const negative = (numerator < 0n) !== (denominator < 0n);
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const q = n / d + (n % d === 0n ? 0n : 1n);
  return negative ? -q : q;
}

/** Floor division. */
export function floorDiv(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new DecimalError('division by zero');
  const negative = (numerator < 0n) !== (denominator < 0n);
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const q = n / d;
  return negative && n % d !== 0n ? -(q + 1n) : negative ? -q : q;
}

/** a * b / SCALE (both scaled) with half-up rounding. */
export function mul(a: bigint, b: bigint): bigint {
  return roundDiv(a * b, SCALE);
}

/** a * b / SCALE truncated toward zero (used where rounding up would create value). */
export function mulFloor(a: bigint, b: bigint): bigint {
  return (a * b) / SCALE;
}

/** a / b (both scaled) with half-up rounding. */
export function div(a: bigint, b: bigint): bigint {
  return roundDiv(a * SCALE, b);
}

/** Apply a basis-point rate, rounding up. Fees always round in the exchange's favour. */
export function mulBpsCeil(a: bigint, bps: number): bigint {
  return ceilDiv(a * BigInt(bps), BPS_DENOMINATOR);
}

/** Apply a basis-point rate, rounding down. */
export function mulBpsFloor(a: bigint, bps: number): bigint {
  return floorDiv(a * BigInt(bps), BPS_DENOMINATOR);
}

/** Parse a user-facing percentage string such as "25" into a fraction of the given total. */
export function percentOf(total: bigint, percent: number): bigint {
  return floorDiv(total * BigInt(Math.round(percent * 100)), 10000n);
}

export function clampNonNegative(a: bigint): bigint {
  return a < 0n ? 0n : a;
}

/** Best-effort conversion for display only. Never use for accounting. */
export function toDisplayNumber(a: bigint): number {
  return Number(a) / Number(SCALE);
}
