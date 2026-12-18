import type { ConnStatus, DepthEvent, KlineEvent, MiniTicker, Timeframe, TickerEvent, TradeEvent } from '../../shared/types';
import { STATIC_MODE } from './mode';

const WS_URL = 'wss://data-stream.binance.vision/ws';
const REST_BASE = 'https://data-api.binance.vision';

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface StreamState {
  status: ConnStatus;
  source: 'ws' | 'relay' | 'none';
  lastMessageAt: number | null;
  ticker: TickerEvent | null;
  book: DepthEvent | null;
  trades: TradeEvent[];
  mini: Record<string, MiniTicker>;
  kline: KlineEvent | null;
  reconnects: number;
  lastError: string | null;
}

const EMPTY: StreamState = {
  status: 'OFFLINE',
  source: 'none',
  lastMessageAt: null,
  ticker: null,
  book: null,
  trades: [],
  mini: {},
  kline: null,
  reconnects: 0,
  lastError: null,
};

/** Direct REST with a server relay fallback when the browser cannot reach Binance. */
async function restJson<T>(direct: string, relay: string): Promise<T> {
  try {
    const response = await fetch(direct, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as T;
  } catch (error) {
    if (STATIC_MODE) throw error; // no server to relay through in the static build
    const response = await fetch(relay, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as T;
  }
}

export async function fetchKlines(symbol: string, interval: Timeframe, limit = 500): Promise<Candle[]> {
  const raw = await restJson<unknown[][]>(
    `${REST_BASE}/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`,
    `/api/market/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`,
  );
  return raw.map((row) => ({
    time: Math.floor(Number(row[0]) / 1000),
    open: Number(row[1]),
    high: Number(row[2]),
    low: Number(row[3]),
    close: Number(row[4]),
    volume: Number(row[5]),
  }));
}

export async function fetchDepth(symbol: string, limit = 20): Promise<DepthEvent> {
  const raw = await restJson<{ bids: [string, string][]; asks: [string, string][] }>(
    `${REST_BASE}/api/v3/depth?symbol=${symbol}&limit=${limit}`,
    `/api/market/depth?symbol=${symbol}&limit=${limit}`,
  );
  return { symbol, bids: raw.bids, asks: raw.asks, eventTime: Date.now() };
}

export async function fetchTrades(symbol: string, limit = 40): Promise<TradeEvent[]> {
  const raw = await restJson<{ id: number; price: string; qty: string; time: number; isBuyerMaker: boolean }[]>(
    `${REST_BASE}/api/v3/trades?symbol=${symbol}&limit=${limit}`,
    `/api/market/trades?symbol=${symbol}&limit=${limit}`,
  );
  return raw
    .map((t) => ({ id: t.id, price: t.price, qty: t.qty, time: t.time, isBuyerMaker: t.isBuyerMaker }))
    .sort((a, b) => b.time - a.time);
}

/**
 * One WebSocket connection, streams switched with SUBSCRIBE messages.
 * Reconnects with exponential backoff, detects silence (stale data) and falls
 * back to the server-side REST relay so the UI can honestly show DELAYED.
 */
class BinanceStream {
  private socket: WebSocket | null = null;
  private symbol = 'BTCUSDT';
  private timeframe: Timeframe = '1m';
  private listeners = new Set<(state: StreamState) => void>();
  private state: StreamState = { ...EMPTY };
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private relayTimer: ReturnType<typeof setInterval> | null = null;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private dirty = false;
  private stopped = true;
  private tradeBuffer: TradeEvent[] = [];

  get current(): StreamState {
    return this.state;
  }

  get activeSymbol(): string {
    return this.symbol;
  }

  subscribe(listener: (state: StreamState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    void this.seedMiniTickers();
    this.open();
    this.watchdog = setInterval(() => this.tick(), 1000);
    this.flushTimer = setInterval(() => this.flush(), 250);
  }

  stop() {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.watchdog) clearInterval(this.watchdog);
    if (this.relayTimer) clearInterval(this.relayTimer);
    if (this.flushTimer) clearInterval(this.flushTimer);
    this.reconnectTimer = null;
    this.watchdog = null;
    this.relayTimer = null;
    this.flushTimer = null;
    this.socket?.close();
    this.socket = null;
  }

  setSymbol(symbol: string) {
    if (symbol === this.symbol) return;
    this.symbol = symbol;
    this.state = { ...this.state, ticker: null, book: null, trades: [], kline: null };
    this.notify();
    this.reconnectNow();
  }

  setTimeframe(timeframe: Timeframe) {
    if (timeframe === this.timeframe) return;
    this.timeframe = timeframe;
    this.reconnectNow();
  }

  /** One REST snapshot so the market list is populated before the stream fills in. */
  private async seedMiniTickers() {
    if (STATIC_MODE) return; // the stream fills the map; there is no server snapshot to seed from
    try {
      const response = await fetch('/api/ticker');
      if (!response.ok) return;
      const body = (await response.json()) as {
        tickers: { symbol: string; lastPrice: string; priceChangePercent: string; high: string; low: string; quoteVolume: string }[];
      };
      const seeded: Record<string, MiniTicker> = { ...this.state.mini };
      for (const ticker of body.tickers) {
        if (seeded[ticker.symbol]?.eventTime && this.state.lastMessageAt) continue;
        seeded[ticker.symbol] = {
          symbol: ticker.symbol,
          close: ticker.lastPrice,
          open: ticker.lastPrice,
          priceChangePercent: ticker.priceChangePercent,
          high: ticker.high,
          low: ticker.low,
          volume: '0',
          quoteVolume: ticker.quoteVolume,
          eventTime: Date.now(),
        };
      }
      this.state = { ...this.state, mini: seeded };
      this.dirty = true;
      this.flush();
    } catch {
      /* the stream will populate the map */
    }
  }

  private streams(): string[] {
    const s = this.symbol.toLowerCase();
    return [`${s}@ticker`, `${s}@trade`, `${s}@kline_${this.timeframe}`, `${s}@depth20@100ms`, '!miniTicker@arr'];
  }

  private open() {
    if (this.stopped) return;
    try {
      const socket = new WebSocket(WS_URL);
      this.socket = socket;
      socket.onopen = () => {
        this.attempt = 0;
        socket.send(JSON.stringify({ method: 'SUBSCRIBE', params: this.streams(), id: 1 }));
      };
      socket.onmessage = (event) => this.handleMessage(event.data as string);
      socket.onerror = () => {
        this.state = { ...this.state, lastError: 'WebSocket error' };
        this.dirty = true;
      };
      socket.onclose = () => {
        this.socket = null;
        this.state = { ...this.state, status: 'OFFLINE' };
        this.notify();
        this.scheduleReconnect();
      };
    } catch (error) {
      this.state = { ...this.state, lastError: error instanceof Error ? error.message : 'WebSocket failed' };
      this.scheduleReconnect();
    }
  }

  private reconnectNow() {
    if (this.stopped) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    this.open();
  }

  private scheduleReconnect() {
    if (this.stopped || this.reconnectTimer) return;
    this.attempt = Math.min(this.attempt + 1, 6);
    const delay = Math.min(1000 * 2 ** (this.attempt - 1), 20000) + Math.random() * 400;
    this.state = { ...this.state, reconnects: this.state.reconnects + 1 };
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, delay);
  }

  private handleMessage(raw: string) {
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return;
    }
    if (Array.isArray(payload)) {
      const next: Record<string, MiniTicker> = {};
      for (const item of payload as Record<string, string>[]) {
        if (!item?.s) continue;
        const open = Number(item.o);
        const close = Number(item.c);
        next[item.s] = {
          symbol: item.s,
          close: item.c,
          open: item.o,
          priceChangePercent: open > 0 ? (((close - open) / open) * 100).toFixed(2) : '0',
          high: item.h,
          low: item.l,
          volume: item.v,
          quoteVolume: item.q,
          eventTime: Number(item.E ?? Date.now()),
        };
      }
      this.state = { ...this.state, mini: { ...this.state.mini, ...next }, lastMessageAt: Date.now(), source: 'ws' };
      this.dirty = true;
      return;
    }
    const data = payload as Record<string, unknown>;
    if (!data || typeof data !== 'object') return;
    if (data.result !== undefined && data.id !== undefined) return; // subscribe ack

    const eventType = data.e as string | undefined;
    if (eventType === '24hrTicker') {
      this.state = {
        ...this.state,
        ticker: {
          symbol: String(data.s),
          lastPrice: String(data.c),
          priceChange: String(data.p),
          priceChangePercent: String(data.P),
          high: String(data.h),
          low: String(data.l),
          volume: String(data.v),
          quoteVolume: String(data.q),
          eventTime: Number(data.E ?? Date.now()),
        },
        lastMessageAt: Date.now(),
        source: 'ws',
      };
      this.dirty = true;
      return;
    }
    if (eventType === 'trade') {
      this.tradeBuffer.unshift({
        id: Number(data.t),
        price: String(data.p),
        qty: String(data.q),
        time: Number(data.T ?? Date.now()),
        isBuyerMaker: Boolean(data.m),
      });
      this.state = { ...this.state, lastMessageAt: Date.now(), source: 'ws' };
      this.dirty = true;
      return;
    }
    if (eventType === 'kline') {
      const k = data.k as Record<string, unknown>;
      this.state = {
        ...this.state,
        kline: {
          symbol: String(data.s),
          interval: String(k.i),
          openTime: Number(k.t),
          closeTime: Number(k.T),
          open: String(k.o),
          high: String(k.h),
          low: String(k.l),
          close: String(k.c),
          volume: String(k.v),
          isClosed: Boolean(k.x),
        },
        lastMessageAt: Date.now(),
        source: 'ws',
      };
      this.dirty = true;
      return;
    }
    if (Array.isArray(data.bids) && Array.isArray(data.asks)) {
      this.state = {
        ...this.state,
        book: {
          symbol: this.symbol,
          bids: data.bids as [string, string][],
          asks: data.asks as [string, string][],
          eventTime: Date.now(),
        },
        lastMessageAt: Date.now(),
        source: 'ws',
      };
      this.dirty = true;
    }
  }

  private tick() {
    const age = this.state.lastMessageAt ? Date.now() - this.state.lastMessageAt : Number.POSITIVE_INFINITY;
    const open = this.socket?.readyState === WebSocket.OPEN;
    let status: ConnStatus = 'OFFLINE';
    if (open && age < 5000) status = 'LIVE';
    else if (age < 30000) status = 'DELAYED';

    if (status !== 'LIVE' && !this.relayTimer) this.startRelay();
    if (status === 'LIVE' && this.relayTimer) {
      clearInterval(this.relayTimer);
      this.relayTimer = null;
    }
    if (status !== this.state.status) {
      this.state = { ...this.state, status };
      this.dirty = true;
    }
    if (age > 25000 && this.socket && open) {
      // Silence on an open socket means a dead feed: reconnect rather than show frozen prices as live.
      this.reconnectNow();
    }
    this.flush();
  }

  /** Server-relayed REST fallback, clearly marked so the UI can show DELAYED. */
  private startRelay() {
    if (this.relayTimer || STATIC_MODE) return;
    const poll = async () => {
      try {
        const [tickers, depth, trades] = await Promise.all([
          fetch('/api/ticker').then((r) => (r.ok ? r.json() : Promise.reject(new Error('relay')))) as Promise<{
            tickers: { symbol: string; lastPrice: string; priceChangePercent: string; high: string; low: string; quoteVolume: string }[];
          }>,
          fetchDepth(this.symbol, 20),
          fetchTrades(this.symbol, 40),
        ]);
        const mini: Record<string, MiniTicker> = {};
        for (const t of tickers.tickers) {
          mini[t.symbol] = {
            symbol: t.symbol,
            close: t.lastPrice,
            open: t.lastPrice,
            priceChangePercent: t.priceChangePercent,
            high: t.high,
            low: t.low,
            volume: '0',
            quoteVolume: t.quoteVolume,
            eventTime: Date.now(),
          };
        }
        const active = tickers.tickers.find((t) => t.symbol === this.symbol);
        this.state = {
          ...this.state,
          mini,
          book: depth,
          trades,
          source: 'relay',
          status: this.state.status === 'OFFLINE' ? 'DELAYED' : this.state.status,
          ticker: active
            ? {
                symbol: active.symbol,
                lastPrice: active.lastPrice,
                priceChange: '0',
                priceChangePercent: active.priceChangePercent,
                high: active.high,
                low: active.low,
                volume: '0',
                quoteVolume: active.quoteVolume,
                eventTime: Date.now(),
              }
            : this.state.ticker,
        };
        this.dirty = true;
      } catch {
        /* relay unavailable too: status stays OFFLINE */
      }
    };
    void poll();
    this.relayTimer = setInterval(poll, 8000);
  }

  private flush() {
    if (!this.dirty) return;
    this.dirty = false;
    if (this.tradeBuffer.length) {
      const merged = [...this.tradeBuffer, ...this.state.trades].slice(0, 40);
      this.tradeBuffer = [];
      this.state = { ...this.state, trades: merged };
    }
    this.notify();
  }

  private notify() {
    for (const listener of this.listeners) listener(this.state);
  }
}

export const marketStream = new BinanceStream();
