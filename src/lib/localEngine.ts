/**
 * Browser-only paper-trading engine.
 *
 * Same rules as the server (server/service.ts), reusing the shared engine and
 * money modules so validation, book walking, fee rounding, reservations and
 * P&L stay identical. State lives in this browser, persisted to IndexedDB.
 */
import type {
  AccountDTO,
  AccountSnapshot,
  BookSnapshot,
  ExecutionDTO,
  HoldingDTO,
  OrderDTO,
  PortfolioSummary,
  SettingsRequest,
  Side,
  SymbolMeta,
  TransactionDTO,
} from '../../shared/types';
import {
  averagePrice,
  describeEmptyPlan,
  feeFor,
  planFills,
  reservationForLimitBuy,
  validateNotional,
  validatePrice,
  validateQuantity,
} from '../../shared/engine';
import { add, div, formatDecimal, min, mul, mulFloor, parseDecimal, sub } from '../../shared/money';
import { ApiClientError } from './errors';
import { clearPersisted, loadPersisted, persist } from './localStore';

const REST_BASE = 'https://data-api.binance.vision';
const DEFAULT_WATCHLIST = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'ADAUSDT', 'DOGEUSDT'];
const MAX_FEE_BPS = 100;
const MAX_SLIPPAGE_BPS = 200;
const MATCH_INTERVAL_MS = 2500;
const PRICE_TTL_MS = 4000;

type OrderType = 'MARKET' | 'LIMIT';
type OrderStatus = 'NEW' | 'PARTIALLY_FILLED' | 'FILLED' | 'CANCELED' | 'EXPIRED' | 'REJECTED';

interface LAccount {
  id: string;
  initialBalance: string;
  usdtFree: string;
  usdtLocked: string;
  feeBps: number;
  slippageBps: number;
  dayStartDate: string;
  dayStartEquity: string;
  createdAt: string;
  updatedAt: string;
}

interface LHolding {
  asset: string;
  symbol: string;
  quantity: string;
  lockedQuantity: string;
  avgCost: string;
  realizedPnl: string;
}

interface LOrder {
  id: string;
  clientOrderId: string;
  symbol: string;
  side: Side;
  type: OrderType;
  status: OrderStatus;
  quantity: string;
  price: string | null;
  filledQuantity: string;
  avgFillPrice: string | null;
  quoteNotional: string;
  feePaid: string;
  lockedAmount: string;
  lockedAsset: string | null;
  rejectReason: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

interface LExecution {
  id: string;
  orderId: string;
  symbol: string;
  side: Side;
  price: string;
  quantity: string;
  quoteNotional: string;
  fee: string;
  feeAsset: string;
  seq: number;
  createdAt: string;
}

interface LTransaction {
  id: string;
  type: string;
  asset: string;
  amount: string;
  balanceAfter: string;
  orderId: string | null;
  executionId: string | null;
  note: string | null;
  createdAt: string;
}

interface LState {
  version: 1;
  account: LAccount;
  holdings: LHolding[];
  orders: LOrder[];
  executions: LExecution[];
  transactions: LTransaction[];
  watchlist: string[];
  metas: Record<string, SymbolMeta>;
}

const fmt = (units: bigint, dp = 8) => formatDecimal(units, { maxDecimals: dp });
const now = () => new Date().toISOString();
const uid = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `id-${Math.random().toString(36).slice(2)}-${Date.now()}`);

function timezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';
  } catch {
    return 'Asia/Kolkata';
  }
}

function todayInTz(tz: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function pct(numerator: bigint, denominator: bigint): number | null {
  if (denominator === 0n) return null;
  return Number((numerator * 10000n) / denominator) / 100;
}

async function fetchJson<T>(url: string, timeoutMs = 12000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

interface RawSymbol {
  symbol: string;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  baseAssetPrecision: number;
  quotePrecision: number;
  isSpotTradingAllowed?: boolean;
  permissionSets?: string[][];
  filters: { filterType: string; minQty?: string; maxQty?: string; stepSize?: string; tickSize?: string; minNotional?: string; notional?: string }[];
}

function decimalsOf(step: string): number {
  const [, frac = ''] = step.split('.');
  return frac.replace(/0+$/, '').length;
}

function toMeta(raw: RawSymbol): SymbolMeta {
  const lot = raw.filters.find((f) => f.filterType === 'LOT_SIZE');
  const priceFilter = raw.filters.find((f) => f.filterType === 'PRICE_FILTER');
  const notionalFilter = raw.filters.find((f) => f.filterType === 'NOTIONAL') || raw.filters.find((f) => f.filterType === 'MIN_NOTIONAL');
  const stepSize = lot?.stepSize ?? '0.00000001';
  const tickSize = priceFilter?.tickSize ?? '0.00000001';
  return {
    symbol: raw.symbol,
    baseAsset: raw.baseAsset,
    quoteAsset: raw.quoteAsset,
    tickSize,
    stepSize,
    minQty: lot?.minQty ?? '0.00000001',
    maxQty: lot?.maxQty ?? null,
    minNotional: notionalFilter?.minNotional ?? notionalFilter?.notional ?? '0',
    basePrecision: decimalsOf(stepSize) || raw.baseAssetPrecision,
    quotePrecision: decimalsOf(tickSize) || raw.quotePrecision,
  };
}

export class LocalEngine {
  private state: LState | null = null;
  private loading: Promise<void> | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private priceCache = new Map<string, string>();
  private priceCacheAt = 0;
  private matcher: ReturnType<typeof setInterval> | null = null;
  private matching = false;

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async ready(): Promise<LState> {
    if (this.state) return this.state;
    if (!this.loading) {
      this.loading = (async () => {
        const stored = await loadPersisted<LState>();
        this.state = stored && stored.version === 1 && stored.account ? stored : this.freshState();
        if (!stored) await persist(this.state);
        this.startMatcher();
      })();
    }
    await this.loading;
    return this.state!;
  }

  private freshState(): LState {
    const created = now();
    return {
      version: 1,
      account: {
        id: uid(),
        initialBalance: '10000',
        usdtFree: '10000',
        usdtLocked: '0',
        feeBps: 10,
        slippageBps: 0,
        dayStartDate: todayInTz(timezone()),
        dayStartEquity: '10000',
        createdAt: created,
        updatedAt: created,
      },
      holdings: [],
      orders: [],
      executions: [],
      transactions: [
        {
          id: uid(),
          type: 'RESET',
          asset: 'USDT',
          amount: '10000',
          balanceAfter: '10000',
          orderId: null,
          executionId: null,
          note: 'Initial simulated balance',
          createdAt: created,
        },
      ],
      watchlist: [...DEFAULT_WATCHLIST],
      metas: {},
    };
  }

  private startMatcher() {
    if (this.matcher || typeof window === 'undefined') return;
    this.matcher = setInterval(() => {
      void this.matchOpenOrders();
    }, MATCH_INTERVAL_MS);
  }

  private async save(): Promise<void> {
    if (this.state) await persist(this.state);
  }

  // ------------------------------------------------------------ market data --

  private async meta(symbol: string): Promise<SymbolMeta> {
    const state = await this.ready();
    const cached = state.metas[symbol];
    if (cached) return cached;
    let payload: { symbols?: RawSymbol[] };
    try {
      payload = await fetchJson<{ symbols?: RawSymbol[] }>(`${REST_BASE}/api/v3/exchangeInfo?symbol=${encodeURIComponent(symbol)}`);
    } catch (error) {
      throw new ApiClientError(
        503,
        'MARKET_DATA_UNAVAILABLE',
        `Binance market data is unreachable, so ${symbol} cannot be validated. ${error instanceof Error ? error.message : ''}`.trim(),
      );
    }
    const raw = payload.symbols?.find((s) => s.symbol === symbol);
    if (!raw || raw.status !== 'TRADING' || raw.quoteAsset !== 'USDT') {
      throw new ApiClientError(400, 'INVALID_SYMBOL', `${symbol} is not an active USDT spot pair on Binance.`);
    }
    const meta = toMeta(raw);
    state.metas[symbol] = meta;
    void this.save();
    return meta;
  }

  /** Used by the UI when a pair is opened so precision and filters are known. */
  async ensureSymbol(symbol: string): Promise<SymbolMeta | null> {
    try {
      return await this.meta(symbol);
    } catch {
      return null;
    }
  }

  private async depth(symbol: string, limit = 100): Promise<BookSnapshot> {
    try {
      const raw = await fetchJson<{ bids: [string, string][]; asks: [string, string][] }>(
        `${REST_BASE}/api/v3/depth?symbol=${encodeURIComponent(symbol)}&limit=${limit}`,
      );
      return {
        symbol,
        bids: raw.bids.map(([price, qty]) => ({ price, qty })),
        asks: raw.asks.map(([price, qty]) => ({ price, qty })),
        fetchedAt: Date.now(),
      };
    } catch (error) {
      throw new ApiClientError(
        503,
        'MARKET_DATA_UNAVAILABLE',
        `Cannot reach Binance market data, so the order was not simulated. ${error instanceof Error ? error.message : ''}`.trim(),
      );
    }
  }

  private async prices(symbols: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const unique = [...new Set(symbols)].filter(Boolean);
    if (!unique.length) return out;
    if (Date.now() - this.priceCacheAt > PRICE_TTL_MS) {
      try {
        const raw = await fetchJson<{ symbol: string; price: string }[]>(
          `${REST_BASE}/api/v3/ticker/price?symbols=${encodeURIComponent(JSON.stringify(unique))}`,
        );
        for (const row of raw) this.priceCache.set(row.symbol, row.price);
        this.priceCacheAt = Date.now();
      } catch {
        /* keep the previous marks rather than inventing prices */
      }
    }
    for (const symbol of unique) {
      const price = this.priceCache.get(symbol);
      if (price) out.set(symbol, price);
    }
    return out;
  }

  // -------------------------------------------------------------- portfolio --

  private computeSummary(state: LState, prices: Map<string, string>): PortfolioSummary {
    const usdtFree = parseDecimal(state.account.usdtFree);
    const usdtLocked = parseDecimal(state.account.usdtLocked);
    const initial = parseDecimal(state.account.initialBalance);
    let invested = 0n;
    let unrealized = 0n;
    let realized = 0n;
    const unpriced: string[] = [];

    for (const holding of state.holdings) {
      realized = add(realized, parseDecimal(holding.realizedPnl));
      const qty = parseDecimal(holding.quantity);
      if (qty <= 0n) continue;
      const avg = parseDecimal(holding.avgCost);
      const price = prices.get(holding.symbol);
      let mark = avg;
      if (price) mark = parseDecimal(price);
      else unpriced.push(holding.symbol);
      const value = mul(qty, mark);
      invested = add(invested, value);
      unrealized = add(unrealized, sub(value, mul(qty, avg)));
    }

    const equity = add(add(usdtFree, usdtLocked), invested);
    const dayStart = parseDecimal(state.account.dayStartEquity);
    const todayPnl = sub(equity, dayStart);
    const totalPnl = sub(equity, initial);

    return {
      equity: fmt(equity),
      usdtTotal: fmt(add(usdtFree, usdtLocked)),
      usdtFree: fmt(usdtFree),
      usdtLocked: fmt(usdtLocked),
      investedValue: fmt(invested),
      realizedPnl: fmt(realized),
      unrealizedPnl: fmt(unrealized),
      todayPnl: fmt(todayPnl),
      todayPct: pct(todayPnl, dayStart),
      totalPnl: fmt(totalPnl),
      totalPnlPct: pct(totalPnl, initial),
      initialBalance: state.account.initialBalance,
      unpricedSymbols: unpriced,
    };
  }

  private holdingDtos(state: LState, prices: Map<string, string>, equity: bigint): HoldingDTO[] {
    const out: HoldingDTO[] = [];
    for (const holding of state.holdings) {
      const qty = parseDecimal(holding.quantity);
      if (qty <= 0n) continue;
      const avg = parseDecimal(holding.avgCost);
      const price = prices.get(holding.symbol);
      const mark = price ? parseDecimal(price) : null;
      const value = mark !== null ? mul(qty, mark) : mul(qty, avg);
      const unrealized = mark !== null ? sub(value, mul(qty, avg)) : null;
      out.push({
        asset: holding.asset,
        symbol: holding.symbol,
        quantity: holding.quantity,
        lockedQuantity: holding.lockedQuantity,
        avgCost: holding.avgCost,
        realizedPnl: holding.realizedPnl,
        markPrice: mark !== null ? fmt(mark) : null,
        marketValue: fmt(value),
        unrealizedPnl: unrealized !== null ? fmt(unrealized) : null,
        unrealizedPct: unrealized !== null ? pct(unrealized, mul(qty, avg)) : null,
        allocationPct: equity > 0n ? pct(value, equity) : null,
        priceStale: mark === null,
      });
    }
    out.sort((a, b) => Number(parseDecimal(b.marketValue ?? '0') - parseDecimal(a.marketValue ?? '0')));
    return out;
  }

  private orderDto(order: LOrder): OrderDTO {
    return { ...order };
  }

  private rollDay(state: LState, equity: bigint): void {
    const today = todayInTz(timezone());
    if (state.account.dayStartDate === today) return;
    state.account.dayStartDate = today;
    state.account.dayStartEquity = fmt(equity);
    state.account.updatedAt = now();
  }

  private async buildSnapshot(): Promise<AccountSnapshot> {
    const state = await this.ready();
    const heldSymbols = state.holdings.filter((h) => parseDecimal(h.quantity) > 0n).map((h) => h.symbol);
    const orderSymbols = state.orders.filter((o) => o.status === 'NEW' || o.status === 'PARTIALLY_FILLED').map((o) => o.symbol);
    const prices = await this.prices([...heldSymbols, ...orderSymbols]);
    const before = this.computeSummary(state, prices);
    this.rollDay(state, parseDecimal(before.equity));
    const summary = this.computeSummary(state, prices);
    const equity = parseDecimal(summary.equity);

    return {
      account: this.accountDto(state),
      summary,
      holdings: this.holdingDtos(state, prices, equity),
      openOrders: state.orders
        .filter((o) => o.status === 'NEW' || o.status === 'PARTIALLY_FILLED')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((o) => this.orderDto(o)),
      recentExecutions: [...state.executions]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.seq - a.seq)
        .slice(0, 25)
        .map((e) => ({ ...e })),
      watchlist: [...state.watchlist],
      symbols: Object.values(state.metas),
      prices: Object.fromEntries(prices),
      serverTime: Date.now(),
      mode: 'browser',
      authMode: 'local',
      tz: timezone(),
    };
  }

  private accountDto(state: LState): AccountDTO {
    return {
      id: state.account.id,
      userId: 'browser',
      initialBalance: state.account.initialBalance,
      usdtFree: state.account.usdtFree,
      usdtLocked: state.account.usdtLocked,
      feeBps: state.account.feeBps,
      slippageBps: state.account.slippageBps,
      dayStartDate: state.account.dayStartDate,
      dayStartEquity: state.account.dayStartEquity,
      createdAt: state.account.createdAt,
      updatedAt: state.account.updatedAt,
    };
  }

  // ------------------------------------------------------------------ reads --

  async bootstrap(): Promise<AccountSnapshot> {
    return this.withLock(() => this.buildSnapshot());
  }

  async summary(): Promise<{ summary: PortfolioSummary; holdings: HoldingDTO[]; account: AccountDTO }> {
    return this.withLock(async () => {
      const snapshot = await this.buildSnapshot();
      return { summary: snapshot.summary, holdings: snapshot.holdings, account: snapshot.account };
    });
  }

  async orders(status: 'open' | 'all' = 'all', limit = 200): Promise<{ orders: OrderDTO[] }> {
    const state = await this.ready();
    const rows = state.orders
      .filter((o) => (status === 'open' ? o.status === 'NEW' || o.status === 'PARTIALLY_FILLED' : true))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
    return { orders: rows.map((o) => this.orderDto(o)) };
  }

  async executions(limit = 200): Promise<{ executions: ExecutionDTO[] }> {
    const state = await this.ready();
    return {
      executions: [...state.executions].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.seq - a.seq).slice(0, limit),
    };
  }

  async transactions(limit = 300): Promise<{ transactions: TransactionDTO[] }> {
    const state = await this.ready();
    return { transactions: [...state.transactions].reverse().slice(0, limit) };
  }

  async health(): Promise<{ ok: boolean; binance: { rest: boolean; latencyMs: number | null; lastError: string | null }; db: { ok: boolean; mode: string }; symbols: number }> {
    const started = Date.now();
    try {
      await fetchJson(`${REST_BASE}/api/v3/ping`, 5000);
      return { ok: true, binance: { rest: true, latencyMs: Date.now() - started, lastError: null }, db: { ok: true, mode: 'browser' }, symbols: 0 };
    } catch (error) {
      return {
        ok: false,
        binance: { rest: false, latencyMs: null, lastError: error instanceof Error ? error.message : 'unreachable' },
        db: { ok: true, mode: 'browser' },
        symbols: 0,
      };
    }
  }

  // ------------------------------------------------------------------ orders --

  async placeOrder(input: {
    clientOrderId: string;
    symbol: string;
    side: 'BUY' | 'SELL';
    type: 'MARKET' | 'LIMIT';
    quantity: string;
    price?: string;
  }) {
    return this.withLock(async () => {
      const state = await this.ready();
      const symbol = String(input.symbol ?? '').toUpperCase();
      const side = String(input.side ?? '').toUpperCase() as Side;
      const type = String(input.type ?? '').toUpperCase() as OrderType;
      const clientOrderId = String(input.clientOrderId ?? '').trim();

      if (!/^[A-Z0-9]{5,24}$/.test(symbol)) throw new ApiClientError(400, 'INVALID_SYMBOL', 'Invalid trading pair.');
      if (side !== 'BUY' && side !== 'SELL') throw new ApiClientError(400, 'INVALID_SIDE', 'Side must be BUY or SELL.');
      if (type !== 'MARKET' && type !== 'LIMIT') throw new ApiClientError(400, 'INVALID_TYPE', 'Order type must be MARKET or LIMIT.');
      if (!clientOrderId || clientOrderId.length > 80) throw new ApiClientError(400, 'INVALID_REQUEST', 'A clientOrderId is required.');

      const duplicate = state.orders.find((o) => o.clientOrderId === clientOrderId);
      if (duplicate) {
        const snapshot = await this.buildSnapshot();
        return {
          duplicate: true,
          order: this.orderDto(duplicate),
          executions: state.executions.filter((e) => e.orderId === duplicate.id),
          summary: snapshot.summary,
          account: snapshot.account,
          holdings: snapshot.holdings,
          warnings: ['This submission was already received. Returning the original order instead of placing a second one.'],
        };
      }

      const meta = await this.meta(symbol);
      let quantity: bigint;
      try {
        quantity = parseDecimal(String(input.quantity ?? ''));
      } catch {
        throw new ApiClientError(400, 'INVALID_QUANTITY', 'Enter a valid quantity.');
      }
      const qtyCheck = validateQuantity(meta, quantity);
      if (!qtyCheck.ok) throw new ApiClientError(400, qtyCheck.code, qtyCheck.message);

      let limitPrice: bigint | undefined;
      if (type === 'LIMIT') {
        try {
          limitPrice = parseDecimal(String(input.price ?? ''));
        } catch {
          throw new ApiClientError(400, 'INVALID_PRICE', 'Enter a valid limit price.');
        }
        const priceCheck = validatePrice(meta, limitPrice);
        if (!priceCheck.ok) throw new ApiClientError(400, priceCheck.code, priceCheck.message);
        const notionalCheck = validateNotional(meta, quantity, limitPrice);
        if (!notionalCheck.ok) throw new ApiClientError(400, notionalCheck.code, notionalCheck.message);
      }

      const snapshot = await this.depth(symbol, 100);
      const book = {
        bids: snapshot.bids.map((l) => ({ price: parseDecimal(l.price), qty: parseDecimal(l.qty) })),
        asks: snapshot.asks.map((l) => ({ price: parseDecimal(l.price), qty: parseDecimal(l.qty) })),
      };

      const plan = planFills({
        side,
        quantity,
        book,
        feeBps: state.account.feeBps,
        slippageBps: state.account.slippageBps,
        limitPrice: type === 'LIMIT' ? limitPrice : undefined,
      });
      const prepared = plan.fills.map((fill) => ({ ...fill, fee: feeFor(fill.notional, state.account.feeBps) }));
      const totalCost = prepared.reduce((sum, fill) => add(sum, add(fill.notional, fill.fee)), 0n);
      const warnings: string[] = [];

      if (type === 'MARKET') {
        if (plan.filledQty === 0n) {
          const reason = describeEmptyPlan(side, book);
          this.recordRejected(state, { symbol, side, type, quantity, price: null, clientOrderId }, 'NO_LIQUIDITY', reason);
          await this.save();
          throw new ApiClientError(409, 'NO_LIQUIDITY', reason);
        }
        const avg = averagePrice(plan)!;
        const notionalCheck = validateNotional(meta, quantity, avg);
        if (!notionalCheck.ok) throw new ApiClientError(400, notionalCheck.code, notionalCheck.message);
        if (plan.remaining > 0n) {
          warnings.push(
            `The order book only had enough liquidity for ${fmt(plan.filledQty, meta.basePrecision)} ${meta.baseAsset}. The rest was cancelled.`,
          );
        }
      }

      const usdtFree = parseDecimal(state.account.usdtFree);
      const usdtLocked = parseDecimal(state.account.usdtLocked);
      const holding = state.holdings.find((h) => h.asset === meta.baseAsset);
      const availableBase = holding ? sub(parseDecimal(holding.quantity), parseDecimal(holding.lockedQuantity)) : 0n;
      let lockedAmount = 0n;
      let lockedAsset: string | null = null;

      if (type === 'LIMIT') {
        if (side === 'BUY') {
          const reserve = reservationForLimitBuy(quantity, limitPrice!, state.account.feeBps);
          if (reserve > usdtFree) {
            const message = `A limit buy of ${fmt(quantity, meta.basePrecision)} ${meta.baseAsset} at ${fmt(limitPrice!, meta.quotePrecision)} needs ${fmt(reserve, 2)} USDT (including fees). You have ${fmt(usdtFree, 2)} USDT available.`;
            this.recordRejected(state, { symbol, side, type, quantity, price: limitPrice!, clientOrderId }, 'INSUFFICIENT_BALANCE', message);
            await this.save();
            throw new ApiClientError(400, 'INSUFFICIENT_BALANCE', message);
          }
          lockedAmount = reserve;
          lockedAsset = 'USDT';
        } else {
          if (quantity > availableBase) {
            const message = `You only have ${fmt(availableBase, meta.basePrecision)} ${meta.baseAsset} available to sell.`;
            this.recordRejected(state, { symbol, side, type, quantity, price: limitPrice!, clientOrderId }, 'INSUFFICIENT_HOLDINGS', message);
            await this.save();
            throw new ApiClientError(400, 'INSUFFICIENT_HOLDINGS', message);
          }
          lockedAmount = quantity;
          lockedAsset = meta.baseAsset;
        }
      } else if (side === 'BUY') {
        if (totalCost > usdtFree) {
          const message = `This market buy needs about ${fmt(totalCost, 2)} USDT including fees, but you only have ${fmt(usdtFree, 2)} USDT available.`;
          this.recordRejected(state, { symbol, side, type, quantity, price: null, clientOrderId }, 'INSUFFICIENT_BALANCE', message);
          await this.save();
          throw new ApiClientError(400, 'INSUFFICIENT_BALANCE', message);
        }
      } else if (quantity > availableBase) {
        const message = `You only have ${fmt(availableBase, meta.basePrecision)} ${meta.baseAsset} available to sell.`;
        this.recordRejected(state, { symbol, side, type, quantity, price: null, clientOrderId }, 'INSUFFICIENT_HOLDINGS', message);
        await this.save();
        throw new ApiClientError(400, 'INSUFFICIENT_HOLDINGS', message);
      }

      const order: LOrder = {
        id: uid(),
        clientOrderId,
        symbol,
        side,
        type,
        status: 'NEW',
        quantity: fmt(quantity, 8),
        price: type === 'LIMIT' ? fmt(limitPrice!, 8) : null,
        filledQuantity: '0',
        avgFillPrice: null,
        quoteNotional: '0',
        feePaid: '0',
        lockedAmount: fmt(lockedAmount, 8),
        lockedAsset,
        rejectReason: null,
        createdAt: now(),
        updatedAt: now(),
        closedAt: null,
      };
      state.orders.push(order);

      if (type === 'LIMIT') {
        if (side === 'BUY') {
          state.account.usdtFree = fmt(sub(usdtFree, lockedAmount), 8);
          state.account.usdtLocked = fmt(add(usdtLocked, lockedAmount), 8);
        } else if (holding) {
          holding.lockedQuantity = fmt(add(parseDecimal(holding.lockedQuantity), lockedAmount), 8);
        }
      }

      const applied: ExecutionDTO[] = [];
      for (const fill of prepared) applied.push(this.applyFill(state, order, meta, fill, fill.fee));

      if (type === 'MARKET' && order.status === 'PARTIALLY_FILLED') {
        order.status = 'EXPIRED';
        order.rejectReason = 'Not enough order-book liquidity to fill the whole order. The remainder was cancelled.';
        order.closedAt = now();
        order.lockedAmount = '0';
        order.updatedAt = now();
      }

      state.account.updatedAt = now();
      await this.save();
      const after = await this.buildSnapshot();
      return {
        duplicate: false,
        order: this.orderDto(order),
        executions: applied,
        summary: after.summary,
        account: after.account,
        holdings: after.holdings,
        warnings,
      };
    });
  }

  private recordRejected(
    state: LState,
    req: { symbol: string; side: Side; type: OrderType; quantity: bigint; price: bigint | null; clientOrderId: string },
    code: string,
    message: string,
  ): void {
    if (state.orders.some((o) => o.clientOrderId === req.clientOrderId)) return;
    state.orders.push({
      id: uid(),
      clientOrderId: req.clientOrderId,
      symbol: req.symbol,
      side: req.side,
      type: req.type,
      status: 'REJECTED',
      quantity: fmt(req.quantity, 8),
      price: req.price !== null ? fmt(req.price, 8) : null,
      filledQuantity: '0',
      avgFillPrice: null,
      quoteNotional: '0',
      feePaid: '0',
      lockedAmount: '0',
      lockedAsset: null,
      rejectReason: `${code}: ${message}`,
      createdAt: now(),
      updatedAt: now(),
      closedAt: now(),
    });
  }

  /** Apply one simulated fill. Mirrors server/service.ts applyFill exactly. */
  private applyFill(state: LState, order: LOrder, meta: SymbolMeta, fill: { price: bigint; qty: bigint; notional: bigint }, fee: bigint): ExecutionDTO {
    let usdtFree = parseDecimal(state.account.usdtFree);
    let usdtLocked = parseDecimal(state.account.usdtLocked);
    let holding = state.holdings.find((h) => h.asset === meta.baseAsset);
    const baseQty = holding ? parseDecimal(holding.quantity) : 0n;
    const baseLocked = holding ? parseDecimal(holding.lockedQuantity) : 0n;
    const avg = holding ? parseDecimal(holding.avgCost) : 0n;
    const realized = holding ? parseDecimal(holding.realizedPnl) : 0n;
    const cost = add(fill.notional, fee);
    let newBaseQty = baseQty;
    let newBaseLocked = baseLocked;
    let newAvg = avg;
    let newRealized = realized;

    if (order.side === 'BUY') {
      if (order.type === 'LIMIT') {
        usdtLocked = sub(usdtLocked, cost);
        if (usdtLocked < 0n) {
          usdtFree = add(usdtFree, usdtLocked);
          usdtLocked = 0n;
        }
      } else {
        usdtFree = sub(usdtFree, cost);
      }
      newBaseQty = add(baseQty, fill.qty);
      newAvg = newBaseQty > 0n ? div(add(mul(baseQty, avg), cost), newBaseQty) : 0n;
    } else {
      newBaseQty = sub(baseQty, fill.qty);
      if (newBaseQty < 0n) newBaseQty = 0n;
      if (order.type === 'LIMIT') {
        newBaseLocked = sub(baseLocked, fill.qty);
        if (newBaseLocked < 0n) newBaseLocked = 0n;
      }
      const proceeds = sub(fill.notional, fee);
      usdtFree = add(usdtFree, proceeds);
      newRealized = add(realized, sub(proceeds, mulFloor(avg, fill.qty)));
      if (newBaseQty === 0n) newAvg = 0n;
    }

    if (!holding) {
      holding = { asset: meta.baseAsset, symbol: order.symbol, quantity: '0', lockedQuantity: '0', avgCost: '0', realizedPnl: '0' };
      state.holdings.push(holding);
    }
    holding.quantity = fmt(newBaseQty, 8);
    holding.lockedQuantity = fmt(newBaseLocked, 8);
    holding.avgCost = fmt(newAvg, 8);
    holding.realizedPnl = fmt(newRealized, 8);

    const filledBefore = parseDecimal(order.filledQuantity);
    const newFilled = add(filledBefore, fill.qty);
    const remaining = sub(parseDecimal(order.quantity), newFilled);

    if (order.type === 'LIMIT' && order.side === 'BUY' && remaining > 0n && order.price) {
      const desired = reservationForLimitBuy(remaining, parseDecimal(order.price), state.account.feeBps);
      if (usdtLocked > desired) {
        usdtFree = add(usdtFree, sub(usdtLocked, desired));
        usdtLocked = desired;
      } else if (usdtLocked < desired) {
        const need = sub(desired, usdtLocked);
        const take = min(need, usdtFree);
        usdtFree = sub(usdtFree, take);
        usdtLocked = add(usdtLocked, take);
      }
    }

    state.account.usdtFree = fmt(usdtFree, 8);
    state.account.usdtLocked = fmt(usdtLocked, 8);
    state.account.updatedAt = now();
    const usdtTotal = add(usdtFree, usdtLocked);

    const newQuote = add(parseDecimal(order.quoteNotional), fill.notional);
    const newFee = add(parseDecimal(order.feePaid), fee);
    const complete = newFilled >= parseDecimal(order.quantity);

    let lockedAfter = parseDecimal(order.lockedAmount);
    if (order.type === 'LIMIT' && order.side === 'BUY') {
      lockedAfter = complete ? 0n : usdtLocked;
    } else if (order.type === 'LIMIT' && order.side === 'SELL') {
      lockedAfter = complete ? 0n : remaining;
      if (complete) holding.lockedQuantity = '0';
    } else {
      lockedAfter = 0n;
    }

    order.filledQuantity = fmt(newFilled, 8);
    order.avgFillPrice = fmt(div(newQuote, newFilled), 8);
    order.quoteNotional = fmt(newQuote, 8);
    order.feePaid = fmt(newFee, 8);
    order.lockedAmount = fmt(lockedAfter, 8);
    order.status = complete ? 'FILLED' : 'PARTIALLY_FILLED';
    order.updatedAt = now();
    order.closedAt = complete ? now() : null;

    const execution: LExecution = {
      id: uid(),
      orderId: order.id,
      symbol: order.symbol,
      side: order.side,
      price: fmt(fill.price, 8),
      quantity: fmt(fill.qty, 8),
      quoteNotional: fmt(fill.notional, 8),
      fee: fmt(fee, 8),
      feeAsset: 'USDT',
      seq: state.executions.filter((e) => e.orderId === order.id).length + 1,
      createdAt: now(),
    };
    state.executions.push(execution);

    const label = `${order.side === 'BUY' ? 'Bought' : 'Sold'} ${fmt(fill.qty, meta.basePrecision)} ${meta.baseAsset} @ ${fmt(fill.price, meta.quotePrecision)}`;
    state.transactions.push({
      id: uid(),
      type: order.side === 'BUY' ? 'TRADE_BUY' : 'TRADE_SELL',
      asset: 'USDT',
      amount: fmt(order.side === 'BUY' ? -fill.notional : fill.notional, 8),
      balanceAfter: fmt(usdtTotal, 8),
      orderId: order.id,
      executionId: execution.id,
      note: label,
      createdAt: now(),
    });
    if (fee > 0n) {
      state.transactions.push({
        id: uid(),
        type: 'FEE',
        asset: 'USDT',
        amount: fmt(-fee, 8),
        balanceAfter: fmt(usdtTotal, 8),
        orderId: order.id,
        executionId: execution.id,
        note: `Simulated fee ${(state.account.feeBps / 100).toFixed(2)}% on ${fmt(fill.notional, 2)} USDT`,
        createdAt: now(),
      });
    }
    state.transactions.push({
      id: uid(),
      type: order.side === 'BUY' ? 'TRADE_BUY' : 'TRADE_SELL',
      asset: meta.baseAsset,
      amount: fmt(order.side === 'BUY' ? fill.qty : -fill.qty, 8),
      balanceAfter: fmt(newBaseQty, 8),
      orderId: order.id,
      executionId: execution.id,
      note: label,
      createdAt: now(),
    });

    return { ...execution };
  }

  async cancelOrder(orderId: string) {
    return this.withLock(async () => {
      const state = await this.ready();
      const order = state.orders.find((o) => o.id === orderId);
      if (!order) throw new ApiClientError(404, 'ORDER_NOT_FOUND', 'That order does not exist.');
      if (order.status !== 'NEW' && order.status !== 'PARTIALLY_FILLED') {
        throw new ApiClientError(409, 'ORDER_NOT_OPEN', `This order is already ${order.status.toLowerCase()}.`);
      }
      const locked = parseDecimal(order.lockedAmount);
      if (order.lockedAsset === 'USDT' && locked > 0n) {
        const free = parseDecimal(state.account.usdtFree);
        const lockedUsdt = parseDecimal(state.account.usdtLocked);
        const release = min(locked, lockedUsdt);
        state.account.usdtFree = fmt(add(free, release), 8);
        state.account.usdtLocked = fmt(sub(lockedUsdt, release), 8);
      } else if (order.lockedAsset && locked > 0n) {
        const holding = state.holdings.find((h) => h.asset === order.lockedAsset);
        if (holding) {
          const next = sub(parseDecimal(holding.lockedQuantity), locked);
          holding.lockedQuantity = fmt(next < 0n ? 0n : next, 8);
        }
      }
      order.status = 'CANCELED';
      order.lockedAmount = '0';
      order.closedAt = now();
      order.updatedAt = now();
      state.account.updatedAt = now();
      await this.save();
      const snapshot = await this.buildSnapshot();
      return { order: this.orderDto(order), summary: snapshot.summary, holdings: snapshot.holdings, account: snapshot.account };
    });
  }

  /** Match resting limit orders against live depth. */
  async matchOpenOrders(): Promise<number> {
    if (this.matching || !this.state) return 0;
    this.matching = true;
    try {
      return await this.withLock(async () => {
        const state = await this.ready();
        const open = state.orders.filter((o) => o.type === 'LIMIT' && (o.status === 'NEW' || o.status === 'PARTIALLY_FILLED'));
        if (!open.length) return 0;
        let fills = 0;
        const bySymbol = new Map<string, LOrder[]>();
        for (const order of open) {
          const list = bySymbol.get(order.symbol) ?? [];
          list.push(order);
          bySymbol.set(order.symbol, list);
        }
        for (const [symbol, orders] of bySymbol) {
          let meta: SymbolMeta;
          let snapshot: BookSnapshot;
          try {
            meta = await this.meta(symbol);
            snapshot = await this.depth(symbol, 100);
          } catch {
            continue; // no market data: leave orders untouched rather than invent a fill
          }
          const book = {
            bids: snapshot.bids.map((l) => ({ price: parseDecimal(l.price), qty: parseDecimal(l.qty) })),
            asks: snapshot.asks.map((l) => ({ price: parseDecimal(l.price), qty: parseDecimal(l.qty) })),
          };
          for (const order of orders) {
            if (order.status !== 'NEW' && order.status !== 'PARTIALLY_FILLED') continue;
            const remaining = sub(parseDecimal(order.quantity), parseDecimal(order.filledQuantity));
            if (remaining <= 0n) continue;
            const plan = planFills({
              side: order.side,
              quantity: remaining,
              book,
              feeBps: state.account.feeBps,
              slippageBps: state.account.slippageBps,
              limitPrice: order.price ? parseDecimal(order.price) : undefined,
            });
            if (!plan.fills.length) continue;
            for (const fill of plan.fills) {
              const fee = feeFor(fill.notional, state.account.feeBps);
              this.applyFill(state, order, meta, fill, fee);
              fills += 1;
            }
          }
        }
        if (fills > 0) await this.save();
        return fills;
      });
    } finally {
      this.matching = false;
    }
  }

  // ---------------------------------------------------------------- settings --

  async resetAccount(input: { initialBalance: string; feeBps: number; slippageBps: number }) {
    return this.withLock(async () => {
      const state = await this.ready();
      let initial: bigint;
      try {
        initial = parseDecimal(String(input.initialBalance ?? '10000'));
      } catch {
        throw new ApiClientError(400, 'INVALID_BALANCE', 'Enter a valid starting balance.');
      }
      if (initial < parseDecimal('100')) throw new ApiClientError(400, 'INVALID_BALANCE', 'Starting balance must be at least 100 USDT.');
      if (initial > parseDecimal('10000000')) throw new ApiClientError(400, 'INVALID_BALANCE', 'Starting balance cannot exceed 10,000,000 USDT.');
      const feeBps = Number(input.feeBps);
      const slippageBps = Number(input.slippageBps);
      if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > MAX_FEE_BPS) throw new ApiClientError(400, 'INVALID_FEE', 'Fee must be between 0 and 1.00%.');
      if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > MAX_SLIPPAGE_BPS) {
        throw new ApiClientError(400, 'INVALID_SLIPPAGE', 'Slippage must be between 0 and 2.00%.');
      }

      state.holdings = [];
      state.orders = [];
      state.executions = [];
      state.transactions = [];
      state.account = {
        ...state.account,
        initialBalance: fmt(initial, 8),
        usdtFree: fmt(initial, 8),
        usdtLocked: '0',
        feeBps,
        slippageBps,
        dayStartDate: todayInTz(timezone()),
        dayStartEquity: fmt(initial, 8),
        updatedAt: now(),
      };
      state.transactions.push({
        id: uid(),
        type: 'RESET',
        asset: 'USDT',
        amount: fmt(initial, 8),
        balanceAfter: fmt(initial, 8),
        orderId: null,
        executionId: null,
        note: 'Account reset to initial simulated balance',
        createdAt: now(),
      });
      await clearPersisted();
      await this.save();
      const snapshot = await this.buildSnapshot();
      return { reset: true, summary: snapshot.summary, holdings: snapshot.holdings, account: snapshot.account };
    });
  }

  async saveSettings(input: SettingsRequest) {
    return this.withLock(async () => {
      const state = await this.ready();
      const feeBps = Number(input.feeBps);
      const slippageBps = Number(input.slippageBps);
      if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > MAX_FEE_BPS) throw new ApiClientError(400, 'INVALID_FEE', 'Fee must be between 0 and 1.00%.');
      if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > MAX_SLIPPAGE_BPS) {
        throw new ApiClientError(400, 'INVALID_SLIPPAGE', 'Slippage must be between 0 and 2.00%.');
      }
      state.account.feeBps = feeBps;
      state.account.slippageBps = slippageBps;
      state.account.updatedAt = now();
      await this.save();
      const snapshot = await this.buildSnapshot();
      return { summary: snapshot.summary, holdings: snapshot.holdings, account: snapshot.account };
    });
  }

  async addWatch(symbol: string) {
    const state = await this.ready();
    const meta = await this.meta(symbol.toUpperCase());
    if (state.watchlist.length >= 40) throw new ApiClientError(400, 'WATCHLIST_FULL', 'A watchlist holds up to 40 pairs.');
    if (!state.watchlist.includes(meta.symbol)) state.watchlist.push(meta.symbol);
    await this.save();
    return { watchlist: [...state.watchlist] };
  }

  async removeWatch(symbol: string) {
    const state = await this.ready();
    state.watchlist = state.watchlist.filter((s) => s !== symbol.toUpperCase());
    await this.save();
    return { watchlist: [...state.watchlist] };
  }

  async tickers() {
    return { tickers: [] as { symbol: string; lastPrice: string; priceChangePercent: string; high: string; low: string; quoteVolume: string }[] };
  }
}

export const localEngine = new LocalEngine();
