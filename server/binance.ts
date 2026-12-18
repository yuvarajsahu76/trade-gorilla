/**
 * Binance public market data (market-data-only endpoints, no API key, no trading).
 * REST: https://data-api.binance.vision
 * WS  : wss://data-stream.binance.vision
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { BookSnapshot, SymbolMeta } from '../shared/types.ts';
import { parseDecimal } from '../shared/money.ts';

const REST_BASE = process.env.BINANCE_REST_BASE || 'https://data-api.binance.vision';
const SYMBOL_TTL_MS = 6 * 60 * 60 * 1000;
const DEPTH_TTL_MS = 900;
const PRICE_TTL_MS = 2000;

export interface Ticker24h {
  symbol: string;
  lastPrice: string;
  priceChangePercent: string;
  high: string;
  low: string;
  quoteVolume: string;
}

interface CacheEntry<T> {
  value: T;
  at: number;
}

let symbolCache: CacheEntry<SymbolMeta[]> | null = null;
let symbolLoad: Promise<SymbolMeta[]> | null = null;
const depthCache = new Map<string, CacheEntry<BookSnapshot>>();
const depthInflight = new Map<string, Promise<BookSnapshot>>();
let tickerCache: CacheEntry<Map<string, string>> | null = null;
let tickerCache24h: CacheEntry<Map<string, Ticker24h>> | null = null;
let tickerInflight: Promise<Map<string, string>> | null = null;

export const lastStatus = {
  rest: false,
  latencyMs: null as number | null,
  lastError: null as string | null,
  lastSuccessAt: null as number | null,
};

async function fetchJson<T>(path: string, timeoutMs = 8000): Promise<T> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${REST_BASE}${path}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json', 'User-Agent': 'trade-gorilla/1.0 (paper trading simulator)' },
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`Binance ${path} -> HTTP ${response.status} ${body.slice(0, 200)}`);
    }
    const json = (await response.json()) as T;
    lastStatus.rest = true;
    lastStatus.latencyMs = Date.now() - started;
    lastStatus.lastError = null;
    lastStatus.lastSuccessAt = Date.now();
    return json;
  } catch (error) {
    lastStatus.rest = false;
    lastStatus.lastError = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

interface RawFilter {
  filterType: string;
  minPrice?: string;
  maxPrice?: string;
  tickSize?: string;
  minQty?: string;
  maxQty?: string;
  stepSize?: string;
  minNotional?: string;
  notional?: string;
}

interface RawSymbol {
  symbol: string;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  baseAssetPrecision: number;
  quotePrecision: number;
  isSpotTradingAllowed?: boolean;
  permissions?: string[];
  permissionSets?: string[][];
  filters: RawFilter[];
}

function decimalsOf(step: string): number {
  const [, frac = ''] = step.split('.');
  return frac.replace(/0+$/, '').length;
}

/** USDT spot pairs currently open for trading, with the filters needed to validate orders. */
const SYMBOL_CACHE_FILE = process.env.TRADE_GORILLA_SYMBOLS_CACHE ?? resolve(process.cwd(), 'data/symbols.json');

function readSymbolCache(): SymbolMeta[] | null {
  try {
    if (!existsSync(SYMBOL_CACHE_FILE)) return null;
    const parsed = JSON.parse(readFileSync(SYMBOL_CACHE_FILE, 'utf8')) as { at: number; symbols: SymbolMeta[] };
    if (!parsed?.symbols?.length || Date.now() - parsed.at > SYMBOL_TTL_MS) return null;
    return parsed.symbols;
  } catch {
    return null;
  }
}

function writeSymbolCache(symbols: SymbolMeta[]): void {
  try {
    mkdirSync(dirname(SYMBOL_CACHE_FILE), { recursive: true });
    writeFileSync(SYMBOL_CACHE_FILE, JSON.stringify({ at: Date.now(), symbols }));
  } catch {
    /* cache is an optimisation only */
  }
}

export async function getSymbols(): Promise<SymbolMeta[]> {
  if (symbolCache && Date.now() - symbolCache.at < SYMBOL_TTL_MS) return symbolCache.value;
  if (!symbolCache) {
    const cached = readSymbolCache();
    if (cached) symbolCache = { value: cached, at: Date.now() };
    if (symbolCache) return symbolCache.value;
  }
  if (symbolLoad) return symbolLoad;
  symbolLoad = (async () => {
    try {
      const raw = await fetchJson<{ symbols: RawSymbol[] }>('/api/v3/exchangeInfo', 30000);
      const metas: SymbolMeta[] = [];
      for (const s of raw.symbols) {
        if (s.status !== 'TRADING') continue;
        if (s.quoteAsset !== 'USDT') continue;
        if (s.isSpotTradingAllowed === false) continue;
        // Binance returns permissions: [] on exchangeInfo; permissionSets carries the real list.
        const permissions = s.permissions && s.permissions.length ? s.permissions : (s.permissionSets?.[0] ?? []);
        if (permissions.length && !permissions.includes('SPOT')) continue;
        const lot = s.filters.find((f) => f.filterType === 'LOT_SIZE');
        const priceFilter = s.filters.find((f) => f.filterType === 'PRICE_FILTER');
        const notionalFilter =
          s.filters.find((f) => f.filterType === 'NOTIONAL') || s.filters.find((f) => f.filterType === 'MIN_NOTIONAL');
        const stepSize = lot?.stepSize ?? '0.00000001';
        const tickSize = priceFilter?.tickSize ?? '0.00000001';
        metas.push({
          symbol: s.symbol,
          baseAsset: s.baseAsset,
          quoteAsset: s.quoteAsset,
          tickSize,
          stepSize,
          minQty: lot?.minQty ?? '0.00000001',
          maxQty: lot?.maxQty ?? null,
          minNotional: notionalFilter?.minNotional ?? notionalFilter?.notional ?? '0',
          basePrecision: decimalsOf(stepSize) || s.baseAssetPrecision,
          quotePrecision: decimalsOf(tickSize) || s.quotePrecision,
        });
      }
      metas.sort((a, b) => a.symbol.localeCompare(b.symbol));
      symbolCache = { value: metas, at: Date.now() };
      writeSymbolCache(metas);
      return metas;
    } finally {
      symbolLoad = null;
    }
  })();
  return symbolLoad;
}

export async function getSymbolMeta(symbol: string): Promise<SymbolMeta | null> {
  const symbols = await getSymbols();
  return symbols.find((s) => s.symbol === symbol) ?? null;
}

/** Order-book snapshot used for simulated fills (server-side, real depth). */
export async function getDepth(symbol: string, limit = 100): Promise<BookSnapshot> {
  const cached = depthCache.get(symbol);
  if (cached && Date.now() - cached.at < DEPTH_TTL_MS) return cached.value;
  const inflight = depthInflight.get(symbol);
  if (inflight) return inflight;
  const task = (async () => {
    try {
      const raw = await fetchJson<{ lastUpdateId: number; bids: [string, string][]; asks: [string, string][] }>(
        `/api/v3/depth?symbol=${encodeURIComponent(symbol)}&limit=${limit}`,
      );
      const snapshot: BookSnapshot = {
        symbol,
        bids: raw.bids.map(([price, qty]) => ({ price, qty })),
        asks: raw.asks.map(([price, qty]) => ({ price, qty })),
        fetchedAt: Date.now(),
      };
      depthCache.set(symbol, { value: snapshot, at: Date.now() });
      return snapshot;
    } finally {
      depthInflight.delete(symbol);
    }
  })();
  depthInflight.set(symbol, task);
  return task;
}

export function toBook(snapshot: BookSnapshot): { bids: { price: bigint; qty: bigint }[]; asks: { price: bigint; qty: bigint }[] } {
  return {
    bids: snapshot.bids.map((l) => ({ price: parseDecimal(l.price), qty: parseDecimal(l.qty) })),
    asks: snapshot.asks.map((l) => ({ price: parseDecimal(l.price), qty: parseDecimal(l.qty) })),
  };
}

/** Mark prices for a set of symbols, cached briefly. */
export async function getPrices(symbols: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(symbols)].filter(Boolean);
  const out = new Map<string, string>();
  if (!unique.length) return out;
  const now = Date.now();
  if (!tickerCache || now - tickerCache.at > PRICE_TTL_MS) {
    if (!tickerInflight) {
      tickerInflight = (async () => {
        try {
          const raw = await fetchJson<{ symbol: string; price: string }[]>('/api/v3/ticker/price');
          const map = new Map<string, string>();
          for (const row of raw) map.set(row.symbol, row.price);
          tickerCache = { value: map, at: Date.now() };
          return map;
        } finally {
          tickerInflight = null;
        }
      })();
    }
    try {
      await tickerInflight;
    } catch {
      /* keep serving the previous cache if the refresh failed */
    }
  }
  const cache = tickerCache;
  for (const symbol of unique) {
    const price = cache?.value.get(symbol);
    if (price) out.set(symbol, price);
  }
  return out;
}

/** 24h tickers for the market list (server-side cache; the browser uses the WS mini-ticker array). */
export async function getTickers24h(): Promise<Map<string, Ticker24h>> {
  const now = Date.now();
  if (tickerCache24h && now - tickerCache24h.at < 15000) return tickerCache24h.value;
  const raw = await fetchJson<Record<string, string>[]>('/api/v3/ticker/24hr', 20000);
  const map = new Map<string, Ticker24h>();
  for (const row of raw) {
    const symbol = row.symbol;
    if (!symbol || !symbol.endsWith('USDT')) continue;
    map.set(symbol, {
      symbol,
      lastPrice: row.lastPrice,
      priceChangePercent: row.priceChangePercent,
      high: row.highPrice,
      low: row.lowPrice,
      quoteVolume: row.quoteVolume,
    });
  }
  tickerCache24h = { value: map, at: Date.now() };
  return map;
}
