/**
 * USD/INR reference rate, used only to *display* the paper account in rupees.
 *
 * The simulator keeps every balance, fill and fee in USDT (the quote asset the
 * Binance pairs actually trade against). Nothing here touches the accounting:
 * a rate is fetched from a public source, kept in memory and cached in
 * localStorage so a reload shows the same numbers straight away.
 *
 * If no rate can be fetched and none was ever cached, `rate` stays null and the
 * UI falls back to USDT instead of inventing a number.
 */
import { useSyncExternalStore } from 'react';
import { parseDecimal, roundDiv, SCALE } from '../../shared/money';

export interface FxSnapshot {
  /** INR per 1 USDT, scaled to 8 decimals. null until a rate is known. */
  rate: bigint | null;
  rateNumber: number | null;
  source: string | null;
  asOf: number | null;
  /** True when the last successful fetch is older than a day. */
  stale: boolean;
  loading: boolean;
  error: string | null;
}

const CACHE_KEY = 'tradegorilla.usdinr.v1';
const REFRESH_MS = 5 * 60 * 1000;
const STALE_MS = 36 * 60 * 60 * 1000;
const MIN_SANE = 40;
const MAX_SANE = 400;

interface Source {
  name: string;
  url: string;
  pick: (body: unknown) => unknown;
}

/** Both endpoints send `access-control-allow-origin: *`, so the static build can read them. */
const SOURCES: Source[] = [
  { name: 'exchangerate-api', url: 'https://open.er-api.com/v6/latest/USD', pick: (b) => (b as { rates?: { INR?: unknown } })?.rates?.INR },
  {
    name: 'currency-api',
    url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.min.json',
    pick: (b) => (b as { usd?: { inr?: unknown } })?.usd?.inr,
  },
];

let state: FxSnapshot = {
  rate: null,
  rateNumber: null,
  source: null,
  asOf: null,
  stale: false,
  loading: false,
  error: null,
};

const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function set(patch: Partial<FxSnapshot>) {
  state = { ...state, ...patch };
  emit();
}

function commitRate(value: number, source: string, asOf: number) {
  if (!Number.isFinite(value) || value < MIN_SANE || value > MAX_SANE) return false;
  const rate = parseDecimal(value.toFixed(6));
  if (rate <= 0n) return false;
  set({ rate, rateNumber: Number(rate) / Number(SCALE), source, asOf, stale: false, loading: false, error: null });
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify({ rate: (Number(rate) / Number(SCALE)).toString(), source, asOf }));
  } catch {
    /* storage may be unavailable; the in-memory rate still works */
  }
  return true;
}

function loadCache() {
  if (typeof window === 'undefined' || state.rate) return;
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { rate?: string; source?: string; asOf?: number };
    const value = Number(parsed.rate);
    const asOf = Number(parsed.asOf);
    if (!Number.isFinite(value) || value < MIN_SANE || value > MAX_SANE) return;
    const rate = parseDecimal(value.toFixed(6));
    set({
      rate,
      rateNumber: value,
      source: parsed.source ? `${parsed.source} (saved)` : 'saved',
      asOf: Number.isFinite(asOf) ? asOf : null,
      stale: Number.isFinite(asOf) ? Date.now() - asOf > STALE_MS : true,
    });
  } catch {
    /* ignore a corrupt cache entry */
  }
}

async function fetchSource(source: Source): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(source.url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = (await response.json()) as unknown;
    const raw = source.pick(body);
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new Error('no INR rate in the response');
    return commitRate(value, source.name, Date.now());
  } finally {
    clearTimeout(timer);
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
let started = false;

export async function refreshFx(): Promise<void> {
  if (state.loading) return;
  set({ loading: true });
  let lastError: string | null = null;
  for (const source of SOURCES) {
    try {
      if (await fetchSource(source)) return;
      lastError = `${source.name}: rate out of range`;
    } catch (error) {
      lastError = `${source.name}: ${error instanceof Error ? error.message : 'failed'}`;
    }
  }
  set({ loading: false, error: lastError ?? 'USD/INR rate unavailable' });
}

/** Idempotent: loads the cached rate, fetches a fresh one, then refreshes every 5 minutes. */
export function startFx(): void {
  if (started) return;
  started = true;
  loadCache();
  void refreshFx();
  timer = setInterval(() => void refreshFx(), REFRESH_MS);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && (!state.asOf || Date.now() - state.asOf > REFRESH_MS)) void refreshFx();
    });
  }
}

export function stopFx(): void {
  if (timer) clearInterval(timer);
  timer = null;
  started = false;
}

export function fxSnapshot(): FxSnapshot {
  return state;
}

export function subscribeFx(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** USDT units -> INR units. null when no rate is known, so callers can fall back honestly. */
export function usdtToInr(units: bigint): bigint | null {
  if (!state.rate) return null;
  return roundDiv(units * state.rate, SCALE);
}

/** INR units -> USDT units. */
export function inrToUsdt(units: bigint): bigint | null {
  if (!state.rate) return null;
  return roundDiv(units * SCALE, state.rate);
}

export function fxRateNumber(): number | null {
  return state.rateNumber;
}

export function useFx(): FxSnapshot {
  return useSyncExternalStore(subscribeFx, fxSnapshot, fxSnapshot);
}
