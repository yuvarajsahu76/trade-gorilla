import { formatDecimal, parseDecimal, roundDiv } from '../../shared/money';
import { usdtToInr, inrToUsdt } from './fx';

/** Parse a decimal string into scaled units, returning null instead of throwing. */
export function units(value: string | number | bigint | null | undefined): bigint | null {
  if (typeof value === 'bigint') return value;
  if (value === null || value === undefined || value === '') return null;
  try {
    return parseDecimal(String(value));
  } catch {
    return null;
  }
}

/** 1234567 -> "12,34,567" (Indian digit grouping: last three, then pairs). */
function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3);
  return `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}`;
}

function rupeeText(text: string): string {
  const negative = text.startsWith('-');
  const body = negative ? text.slice(1) : text;
  const [intPart = '0', frac] = body.split('.');
  const grouped = groupIndian(intPart);
  return `${negative ? '-' : ''}₹${frac ? `${grouped}.${frac}` : grouped}`;
}

export function fmtNumber(value: string | number | bigint | null | undefined, maxDecimals = 8): string {
  const parsed = units(value);
  if (parsed === null) return '-';
  return formatDecimal(parsed, { maxDecimals, group: true });
}

/** Plain quote-currency amount (USDT units) with western grouping. Used where USDT is genuinely the unit. */
export function fmtMoney(value: string | number | bigint | null | undefined, dp = 2): string {
  const parsed = units(value);
  if (parsed === null) return '-';
  return formatDecimal(parsed, { maxDecimals: dp, minDecimals: dp, group: true });
}

/**
 * A money amount, converted from USDT to rupees with Indian digit grouping.
 * Falls back to "N USDT" when no USD/INR rate is available, never to a guessed rate.
 */
export function fmtInr(value: string | number | bigint | null | undefined, dp = 2): string {
  const parsed = units(value);
  if (parsed === null) return '-';
  const inr = usdtToInr(parsed);
  if (inr === null) return `${formatDecimal(parsed, { maxDecimals: dp, minDecimals: dp, group: true })} USDT`;
  return rupeeText(formatDecimal(inr, { maxDecimals: dp, minDecimals: dp }));
}

export function fmtSignedInr(value: string | number | bigint | null | undefined, dp = 2): string {
  const parsed = units(value);
  if (parsed === null) return '-';
  const sign = parsed > 0n ? '+' : parsed < 0n ? '-' : '';
  return `${sign}${fmtInr(parsed < 0n ? -parsed : parsed, dp)}`;
}

/** True when prices can be shown in rupees (a rate has loaded). */
export function hasFx(): boolean {
  return usdtToInr(1n) !== null;
}

/**
 * A per-coin price, converted to rupees. Decimals follow the rupee magnitude so a
 * cheap coin keeps its detail and an expensive one stays readable.
 */
export function fmtInrPrice(value: string | number | bigint | null | undefined, tickPrecision = 2): string {
  const parsed = units(value);
  if (parsed === null) return '-';
  const inr = usdtToInr(parsed);
  if (inr === null) return fmtPrice(parsed, tickPrecision);
  const amount = Number(inr) / 1e8;
  const dp = amount >= 1 ? 2 : amount >= 0.01 ? 4 : amount >= 0.0001 ? 6 : 8;
  return rupeeText(formatDecimal(inr, { maxDecimals: dp, minDecimals: Math.min(dp, 2) }));
}

/** Plain price string in rupees without the symbol, for chart axes and inputs. */
export function fmtInrPricePlain(value: string | number | bigint | null | undefined, tickPrecision = 2): string {
  const parsed = units(value);
  if (parsed === null) return '-';
  const inr = usdtToInr(parsed);
  if (inr === null) return formatDecimal(parsed, { maxDecimals: tickPrecision, minDecimals: 2, group: true });
  return formatDecimal(inr, { maxDecimals: Math.min(8, tickPrecision + 2), minDecimals: 2 });
}

/** Rupee amount as a plain editable string (no symbol, no separators), for form fields. */
export function inrInputFromUsdt(value: string | number | bigint | null | undefined, dp = 2): string {
  const parsed = units(value);
  if (parsed === null) return '';
  const inr = usdtToInr(parsed);
  if (inr === null) return formatDecimal(parsed, { maxDecimals: dp, minDecimals: 0 });
  const text = formatDecimal(inr, { maxDecimals: dp, minDecimals: 0 });
  return text === '-0' ? '0' : text;
}

/** A rupee amount typed into a field, converted back to USDT units for the engine. */
export function usdtFromInrInput(text: string): bigint | null {
  const parsed = units(text.replace(/[^0-9.]/g, ''));
  if (parsed === null) return null;
  const converted = inrToUsdt(parsed);
  return converted === null ? parsed : converted;
}

/** Round a price to the pair's tick size (nearest), so a rupee price maps onto a valid USDT tick. */
export function snapToTick(price: bigint, tick: bigint): bigint {
  if (tick <= 0n || price <= 0n) return price;
  const snapped = roundDiv(price, tick) * tick;
  return snapped <= 0n ? tick : snapped;
}

/** Big rupee totals in lakh/crore, for 24h volumes and other large figures. */
export function fmtInrCompact(value: string | number | bigint | null | undefined): string {
  const parsed = units(value);
  if (parsed === null) return '-';
  const inr = usdtToInr(parsed);
  if (inr === null) return `${formatDecimal(parsed, { maxDecimals: 0, group: true })} USDT`;
  const amount = Number(inr) / 1e8;
  const scale = amount >= 1e7 ? { by: 1e7, unit: ' Cr', dp: 0 } : amount >= 1e5 ? { by: 1e5, unit: ' L', dp: 1 } : null;
  if (!scale) return fmtInr(parsed, 0);
  const [whole, frac] = (amount / scale.by).toFixed(scale.dp).split('.');
  return `₹${groupIndian(whole)}${frac ? `.${frac}` : ''}${scale.unit}`;
}

export function fmtPrice(value: string | number | bigint | null | undefined, tickPrecision = 2): string {
  const parsed = units(value);
  if (parsed === null) return '-';
  const num = Number(value);
  const dp = !Number.isFinite(num) || num === 0 ? Math.max(tickPrecision, 2) : num < 0.0001 ? 8 : num < 0.01 ? 6 : num < 1 ? Math.max(tickPrecision, 4) : Math.max(tickPrecision, 2);
  return formatDecimal(parsed, { maxDecimals: dp, minDecimals: Math.min(dp, 2), group: true });
}

export function fmtQty(value: string | number | bigint | null | undefined, precision = 8): string {
  const parsed = units(value);
  if (parsed === null) return '-';
  return formatDecimal(parsed, { maxDecimals: Math.min(Math.max(precision, 0), 8) });
}

export function fmtPct(value: number | null | undefined, dp = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '-';
  return `${value > 0 ? '+' : ''}${value.toFixed(dp)}%`;
}

export type Tone = 'pos' | 'neg' | 'flat';

export function toneOf(value: string | number | bigint | null | undefined): Tone {
  if (value === null || value === undefined) return 'flat';
  if (typeof value === 'bigint') return value > 0n ? 'pos' : value < 0n ? 'neg' : 'flat';
  if (typeof value === 'number') return value > 0 ? 'pos' : value < 0 ? 'neg' : 'flat';
  const parsed = units(value);
  if (parsed === null) return 'flat';
  return parsed > 0n ? 'pos' : parsed < 0n ? 'neg' : 'flat';
}

export const toneText: Record<Tone, string> = {
  pos: 'text-pos',
  neg: 'text-neg',
  flat: 'text-ink-700',
};

export function toneTextOf(value: string | number | bigint | null | undefined): string {
  return toneText[toneOf(value)];
}

export function timeAgo(iso: string | number | null | undefined): string {
  if (iso === null || iso === undefined) return '-';
  const time = typeof iso === 'number' ? iso : Date.parse(String(iso));
  if (!Number.isFinite(time)) return '-';
  const seconds = Math.max(0, Math.round((Date.now() - time) / 1000));
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function fmtClock(time: number | string, tz: string): string {
  const date = typeof time === 'number' ? new Date(time) : new Date(Date.parse(time));
  if (Number.isNaN(date.getTime())) return '-';
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(date);
}

export function fmtDateTime(value: string | number, tz: string): string {
  const date = typeof value === 'number' ? new Date(value) : new Date(Date.parse(value));
  if (Number.isNaN(date.getTime())) return '-';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

export function fmtDay(value: string | number, tz: string): string {
  const date = typeof value === 'number' ? new Date(value) : new Date(Date.parse(value));
  if (Number.isNaN(date.getTime())) return '-';
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: '2-digit', month: 'short', year: 'numeric' }).format(date);
}

export function baseOf(symbol: string): string {
  return symbol.endsWith('USDT') ? symbol.slice(0, -4) : symbol;
}

export function clampText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
