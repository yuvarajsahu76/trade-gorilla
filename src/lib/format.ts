import { formatDecimal, parseDecimal } from '../../shared/money';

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

export function fmtNumber(value: string | number | bigint | null | undefined, maxDecimals = 8): string {
  const parsed = units(value);
  if (parsed === null) return '-';
  return formatDecimal(parsed, { maxDecimals, group: true });
}

export function fmtMoney(value: string | number | bigint | null | undefined, dp = 2): string {
  const parsed = units(value);
  if (parsed === null) return '-';
  return formatDecimal(parsed, { maxDecimals: dp, minDecimals: dp, group: true });
}

export function fmtUsd(value: string | number | bigint | null | undefined, dp = 2): string {
  const parsed = typeof value === 'bigint' ? value : units(value);
  if (parsed === null) return '-';
  const abs = parsed < 0n ? -parsed : parsed;
  const tiny = abs > 0n && abs < parseDecimal('0.01');
  const text = formatDecimal(parsed, { maxDecimals: tiny ? 6 : dp, minDecimals: tiny ? 2 : dp, group: true });
  return `${text.startsWith('-') ? '-' : ''}$${text.replace('-', '')}`;
}

export function fmtSignedUsd(value: string | number | bigint | null | undefined, dp = 2): string {
  const parsed = units(value);
  if (parsed === null) return '-';
  const sign = parsed > 0n ? '+' : parsed < 0n ? '-' : '';
  return `${sign}$${fmtUsd(parsed < 0n ? -parsed : parsed, dp)}`;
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

export function baseOf(symbol: string): string {
  return symbol.endsWith('USDT') ? symbol.slice(0, -4) : symbol;
}

export function clampText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
