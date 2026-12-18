/**
 * Paper-trading service: order validation, simulated execution, reservations,
 * portfolio maths. All mutations happen server-side inside SQLite transactions.
 */
import type {
  AccountDTO,
  AccountSnapshot,
  BookSnapshot,
  ExecutionDTO,
  HoldingDTO,
  OrderDTO,
  PortfolioSummary,
  ResetAccountRequest,
  SettingsRequest,
  Side,
  SymbolMeta,
  TransactionDTO,
} from '../shared/types.ts';
import { Store, type AccountRow, type HoldingRow, type OrderRow } from './db.ts';
import * as binance from './binance.ts';
import {
  averagePrice,
  describeEmptyPlan,
  feeFor,
  planFills,
  reservationForLimitBuy,
  validateNotional,
  validatePrice,
  validateQuantity,
} from '../shared/engine.ts';
import { add, div, formatDecimal, min, mul, mulFloor, parseDecimal, sub } from '../shared/money.ts';

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Market-data dependency, so tests can inject a controlled order book. */
export interface MarketData {
  getSymbols(): Promise<SymbolMeta[]>;
  getSymbolMeta(symbol: string): Promise<SymbolMeta | null>;
  getDepth(symbol: string, limit?: number): Promise<BookSnapshot>;
  getPrices(symbols: string[]): Promise<Map<string, string>>;
}

interface RejectRequest {
  symbol: string;
  side: Side;
  type: 'MARKET' | 'LIMIT';
  quantity: bigint;
  price: bigint | null;
  clientOrderId: string;
}

/** A rejection that must still leave an audit row behind, so it is thrown out of the transaction. */
class RejectError extends ApiError {
  readonly req: RejectRequest;
  constructor(status: number, code: string, message: string, req: RejectRequest) {
    super(status, code, message);
    this.req = req;
  }
}

export interface ServiceConfig {
  initialBalance: string;
  feeBps: number;
  slippageBps: number;
  tz: string;
  mode: 'local' | 'supabase';
  authMode: 'local' | 'supabase';
  market: MarketData;
}

const MAX_FEE_BPS = 100; // 1.00%
const MAX_SLIPPAGE_BPS = 200; // 2.00%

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

function fmt(units: bigint, decimals = 8): string {
  return formatDecimal(units, { maxDecimals: decimals, minDecimals: 0 });
}

export class TradingService {
  constructor(
    private readonly store: Store,
    private readonly config: ServiceConfig,
  ) {}

  get today(): string {
    return todayInTz(this.config.tz);
  }

  account(userId: string): AccountRow {
    return this.store.ensureAccount(userId, {
      initialBalance: this.config.initialBalance,
      feeBps: this.config.feeBps,
      slippageBps: this.config.slippageBps,
      day: this.today,
    });
  }

  // ---------------------------------------------------------------- DTOs ----

  private accountDto(row: AccountRow): AccountDTO {
    return {
      id: row.id,
      userId: row.user_id,
      initialBalance: row.initial_balance,
      usdtFree: row.usdt_free,
      usdtLocked: row.usdt_locked,
      feeBps: row.fee_bps,
      slippageBps: row.slippage_bps,
      dayStartDate: row.day_start_date,
      dayStartEquity: row.day_start_equity,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private orderDto(row: OrderRow): OrderDTO {
    return {
      id: row.id,
      clientOrderId: row.client_order_id,
      symbol: row.symbol,
      side: row.side,
      type: row.type,
      status: row.status as OrderDTO['status'],
      quantity: row.quantity,
      price: row.price,
      filledQuantity: row.filled_quantity,
      avgFillPrice: row.avg_fill_price,
      quoteNotional: row.quote_notional,
      feePaid: row.fee_paid,
      lockedAmount: row.locked_amount,
      rejectReason: row.reject_reason,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      closedAt: row.closed_at,
    };
  }

  private executionDto(row: ReturnType<Store['executions']>[number]): ExecutionDTO {
    return {
      id: row.id,
      orderId: row.order_id,
      symbol: row.symbol,
      side: row.side,
      price: row.price,
      quantity: row.quantity,
      quoteNotional: row.quote_notional,
      fee: row.fee,
      feeAsset: row.fee_asset,
      seq: Number(row.seq),
      createdAt: row.created_at,
    };
  }

  // ------------------------------------------------------------- portfolio --

  private computeSummary(account: AccountRow, holdings: HoldingRow[], prices: Map<string, string>): PortfolioSummary {
    const usdtFree = parseDecimal(account.usdt_free);
    const usdtLocked = parseDecimal(account.usdt_locked);
    const initial = parseDecimal(account.initial_balance);
    let invested = 0n;
    let unrealized = 0n;
    let realized = 0n;
    const unpriced: string[] = [];

    for (const h of holdings) {
      realized = add(realized, parseDecimal(h.realized_pnl));
      const qty = parseDecimal(h.quantity);
      if (qty <= 0n) continue;
      const avg = parseDecimal(h.avg_cost);
      const price = prices.get(h.symbol);
      let mark = avg;
      if (price) {
        mark = parseDecimal(price);
      } else {
        unpriced.push(h.symbol);
      }
      const value = mul(qty, mark);
      invested = add(invested, value);
      unrealized = add(unrealized, sub(value, mul(qty, avg)));
    }

    const equity = add(add(usdtFree, usdtLocked), invested);
    const dayStart = parseDecimal(account.day_start_equity);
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
      initialBalance: account.initial_balance,
      unpricedSymbols: unpriced,
    };
  }

  private holdingDtos(holdings: HoldingRow[], prices: Map<string, string>, equity: bigint): HoldingDTO[] {
    const out: HoldingDTO[] = [];
    for (const h of holdings) {
      const qty = parseDecimal(h.quantity);
      if (qty <= 0n) continue;
      const avg = parseDecimal(h.avg_cost);
      const price = prices.get(h.symbol);
      const mark = price ? parseDecimal(price) : null;
      const value = mark !== null ? mul(qty, mark) : mul(qty, avg);
      const unrealized = mark !== null ? sub(value, mul(qty, avg)) : null;
      out.push({
        asset: h.asset,
        symbol: h.symbol,
        quantity: h.quantity,
        lockedQuantity: h.locked_quantity,
        avgCost: h.avg_cost,
        realizedPnl: h.realized_pnl,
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

  /** Roll the daily P&L anchor forward when the calendar day changes in the user's timezone. */
  private rollDay(account: AccountRow, equity: bigint): AccountRow {
    const today = this.today;
    if (account.day_start_date === today) return account;
    this.store.updateAccount(account.id, { day_start_date: today, day_start_equity: fmt(equity) });
    return this.store.accountById(account.id);
  }

  private async pricesFor(holdings: HoldingRow[], orders: OrderRow[]): Promise<Map<string, string>> {
    const symbols = new Set<string>();
    for (const h of holdings) if (parseDecimal(h.quantity) > 0n) symbols.add(h.symbol);
    for (const o of orders) symbols.add(o.symbol);
    try {
      return await this.config.market.getPrices([...symbols]);
    } catch {
      return new Map();
    }
  }

  async snapshot(userId: string): Promise<AccountSnapshot> {
    let account = this.account(userId);
    const holdings = this.store.holdings(account.id);
    const openOrders = this.store.openOrders(account.id);
    const prices = await this.pricesFor(holdings, openOrders);
    const summary = this.computeSummary(account, holdings, prices);
    account = this.rollDay(account, parseDecimal(summary.equity));
    const summaryAfter = this.computeSummary(account, holdings, prices);
    let symbols: SymbolMeta[] = [];
    try {
      symbols = await this.config.market.getSymbols();
    } catch {
      symbols = [];
    }
    return {
      account: this.accountDto(account),
      summary: summaryAfter,
      holdings: this.holdingDtos(holdings, prices, parseDecimal(summaryAfter.equity)),
      openOrders: openOrders.map((o) => this.orderDto(o)),
      recentExecutions: this.store.executions(account.id, 25).map((e) => this.executionDto(e)),
      watchlist: this.store.watchlist(account.id),
      symbols,
      prices: Object.fromEntries(prices),
      serverTime: Date.now(),
      mode: this.config.mode,
      authMode: this.config.authMode,
      tz: this.config.tz,
    };
  }

  async summary(userId: string): Promise<{ summary: PortfolioSummary; holdings: HoldingDTO[]; account: AccountDTO }> {
    let account = this.account(userId);
    const holdings = this.store.holdings(account.id);
    const openOrders = this.store.openOrders(account.id);
    const prices = await this.pricesFor(holdings, openOrders);
    const first = this.computeSummary(account, holdings, prices);
    account = this.rollDay(account, parseDecimal(first.equity));
    const summary = this.computeSummary(account, holdings, prices);
    return { summary, holdings: this.holdingDtos(holdings, prices, parseDecimal(summary.equity)), account: this.accountDto(account) };
  }

  // ---------------------------------------------------------------- orders --

  async placeOrder(userId: string, input: Record<string, unknown>) {
    const symbol = String(input.symbol ?? '').toUpperCase();
    const side = String(input.side ?? '').toUpperCase() as Side;
    const type = String(input.type ?? '').toUpperCase() as 'MARKET' | 'LIMIT';
    const clientOrderId = String(input.clientOrderId ?? '').trim();

    if (!/^[A-Z0-9]{5,24}$/.test(symbol)) throw new ApiError(400, 'INVALID_SYMBOL', 'Invalid trading pair.');
    if (side !== 'BUY' && side !== 'SELL') throw new ApiError(400, 'INVALID_SIDE', 'Side must be BUY or SELL.');
    if (type !== 'MARKET' && type !== 'LIMIT') throw new ApiError(400, 'INVALID_TYPE', 'Order type must be MARKET or LIMIT.');
    if (!clientOrderId || clientOrderId.length > 80) throw new ApiError(400, 'INVALID_REQUEST', 'A clientOrderId is required for duplicate protection.');

    const account = this.account(userId);

    // Idempotency: a retried submission returns the original order instead of filling twice.
    const existing = this.store.orderByClientId(account.id, clientOrderId);
    if (existing) {
      const { summary, holdings, account: acc } = await this.summary(userId);
      return {
        duplicate: true,
        order: this.orderDto(existing),
        executions: this.store.executionsForOrder(existing.id).map((e) => this.executionDto(e)),
        summary,
        account: acc,
        holdings,
        warnings: ['This submission was already received. Returning the original order instead of placing a second one.'],
      };
    }

    const meta = await this.metaFor(symbol);

    let quantity: bigint;
    try {
      quantity = parseDecimal(String(input.quantity ?? ''));
    } catch {
      throw new ApiError(400, 'INVALID_QUANTITY', 'Enter a valid quantity.');
    }
    const qtyCheck = validateQuantity(meta, quantity);
    if (!qtyCheck.ok) throw new ApiError(400, qtyCheck.code, qtyCheck.message);

    let limitPrice: bigint | undefined;
    if (type === 'LIMIT') {
      try {
        limitPrice = parseDecimal(String(input.price ?? ''));
      } catch {
        throw new ApiError(400, 'INVALID_PRICE', 'Enter a valid limit price.');
      }
      const priceCheck = validatePrice(meta, limitPrice);
      if (!priceCheck.ok) throw new ApiError(400, priceCheck.code, priceCheck.message);
      const notionalCheck = validateNotional(meta, quantity, limitPrice);
      if (!notionalCheck.ok) throw new ApiError(400, notionalCheck.code, notionalCheck.message);
    }

    let book: { bids: { price: bigint; qty: bigint }[]; asks: { price: bigint; qty: bigint }[] };
    try {
      const snapshot = await this.config.market.getDepth(symbol, 100);
      book = binance.toBook(snapshot);
    } catch (error) {
      throw new ApiError(
        503,
        'MARKET_DATA_UNAVAILABLE',
        `Cannot reach Binance market data, so the order was not simulated. ${error instanceof Error ? error.message : ''}`.trim(),
      );
    }

    const warnings: string[] = [];
    const plan = planFills({
      side,
      quantity,
      book,
      feeBps: account.fee_bps,
      slippageBps: account.slippage_bps,
      limitPrice: type === 'LIMIT' ? limitPrice : undefined,
    });
    // Fees are charged per fill (each rounded up), so affordability uses their exact sum.
    const preparedFills = plan.fills.map((fill) => ({ ...fill, fee: feeFor(fill.notional, account.fee_bps) }));
    const totalFillCost = preparedFills.reduce((sum, fill) => add(sum, add(fill.notional, fill.fee)), 0n);

    if (type === 'MARKET') {
      if (plan.filledQty === 0n) {
        const reason = describeEmptyPlan(side, book);
        this.recordRejected(account, { symbol, side, type, quantity, price: null, clientOrderId }, 'NO_LIQUIDITY', reason, meta);
        throw new ApiError(409, 'NO_LIQUIDITY', reason);
      }
      const avg = averagePrice(plan)!;
      const notionalCheck = validateNotional(meta, quantity, avg);
      if (!notionalCheck.ok) throw new ApiError(400, notionalCheck.code, notionalCheck.message);
      if (plan.remaining > 0n) {
        warnings.push(
          `The order book only had enough liquidity for ${fmt(plan.filledQty, meta.basePrecision)} ${meta.baseAsset}. The rest was cancelled.`,
        );
      }
    }

    const orderId = crypto.randomUUID();
    let result: { order: OrderRow; executions: ExecutionDTO[] };

    try {
      result = this.store.tx(() => {
        const acc = this.store.accountById(account.id);
        const usdtFree = parseDecimal(acc.usdt_free);
        const usdtLocked = parseDecimal(acc.usdt_locked);
        const holding = this.store.holding(acc.id, meta.baseAsset);
        const holdingQty = holding ? parseDecimal(holding.quantity) : 0n;
        const holdingLocked = holding ? parseDecimal(holding.locked_quantity) : 0n;
        const availableBase = sub(holdingQty, holdingLocked);

        let lockedAmount = 0n;
        let lockedAsset: string | null = null;

        if (type === 'LIMIT') {
          if (side === 'BUY') {
            const reserve = reservationForLimitBuy(quantity, limitPrice!, acc.fee_bps);
            if (reserve > usdtFree) {
              throw new RejectError(
                400,
                'INSUFFICIENT_BALANCE',
                `A limit buy of ${fmt(quantity, meta.basePrecision)} ${meta.baseAsset} at ${fmt(limitPrice!, meta.quotePrecision)} needs ${fmt(reserve, 2)} USDT (including fees). You have ${fmt(usdtFree, 2)} USDT available.`,
                { symbol, side, type, quantity, price: limitPrice!, clientOrderId },
              );
            }
            lockedAmount = reserve;
            lockedAsset = 'USDT';
          } else {
            if (quantity > availableBase) {
              throw new RejectError(
                400,
                'INSUFFICIENT_HOLDINGS',
                `You only have ${fmt(availableBase, meta.basePrecision)} ${meta.baseAsset} available to sell.`,
                { symbol, side, type, quantity, price: limitPrice!, clientOrderId },
              );
            }
            lockedAmount = quantity;
            lockedAsset = meta.baseAsset;
          }
        } else if (side === 'BUY') {
          const cost = totalFillCost;
          if (cost > usdtFree) {
            throw new RejectError(
              400,
              'INSUFFICIENT_BALANCE',
              `This market buy needs about ${fmt(cost, 2)} USDT including fees, but you only have ${fmt(usdtFree, 2)} USDT available.`,
              { symbol, side, type, quantity, price: null, clientOrderId },
            );
          }
        } else {
          if (quantity > availableBase) {
            throw new RejectError(
              400,
              'INSUFFICIENT_HOLDINGS',
              `You only have ${fmt(availableBase, meta.basePrecision)} ${meta.baseAsset} available to sell.`,
              { symbol, side, type, quantity, price: null, clientOrderId },
            );
          }
        }

        this.store.insertOrder({
          id: orderId,
          account_id: acc.id,
          client_order_id: clientOrderId,
          symbol,
          side,
          type,
          status: 'NEW',
          quantity: fmt(quantity, 8),
          price: type === 'LIMIT' ? fmt(limitPrice!, 8) : null,
          filled_quantity: '0',
          avg_fill_price: null,
          quote_notional: '0',
          fee_paid: '0',
          locked_amount: fmt(lockedAmount, 8),
          locked_asset: lockedAsset,
          reject_reason: null,
          closed_at: null,
        });

        if (type === 'LIMIT') {
          if (side === 'BUY') {
            this.store.updateAccount(acc.id, {
              usdt_free: fmt(sub(usdtFree, lockedAmount), 8),
              usdt_locked: fmt(add(usdtLocked, lockedAmount), 8),
            });
          } else {
            const h = holding!;
            this.store.upsertHolding({
              ...h,
              locked_quantity: fmt(add(parseDecimal(h.locked_quantity), lockedAmount), 8),
            });
          }
        }

        const applied: ExecutionDTO[] = [];
        for (const fill of preparedFills) {
          applied.push(this.applyFill(orderId, meta, fill, fill.fee, side, type));
        }
        if (type === 'MARKET') {
          const placed = this.store.orderById(acc.id, orderId)!;
          if (placed.status === 'PARTIALLY_FILLED') {
            // Market orders cannot wait: whatever the book could not supply is cancelled.
            this.store.updateOrder(orderId, {
              status: 'EXPIRED',
              reject_reason: 'Not enough order-book liquidity to fill the whole order. The remainder was cancelled.',
              closed_at: new Date().toISOString(),
              locked_amount: '0',
            });
          }
        }
        return { order: this.store.orderById(acc.id, orderId)!, executions: applied };
      });
    } catch (error) {
      if (error instanceof RejectError) {
        this.recordRejected(account, error.req, error.code, error.message, meta);
        throw new ApiError(error.status, error.code, error.message);
      }
      if (error instanceof ApiError) throw error;
      if (error instanceof Error && error.message.includes('UNIQUE constraint failed')) {
        const dup = this.store.orderByClientId(account.id, clientOrderId);
        if (dup) {
          const { summary, holdings, account: acc } = await this.summary(userId);
          return {
            duplicate: true,
            order: this.orderDto(dup),
            executions: this.store.executionsForOrder(dup.id).map((e) => this.executionDto(e)),
            summary,
            account: acc,
            holdings,
            warnings: ['Duplicate submission ignored. Returning the original order.'],
          };
        }
      }
      throw error;
    }

    const after = await this.summary(userId);
    return {
      duplicate: false,
      order: this.orderDto(result.order),
      executions: result.executions,
      summary: after.summary,
      account: after.account,
      holdings: after.holdings,
      warnings,
    };
  }

  /** Apply one simulated fill to the ledger and return its execution row. Must run inside a transaction. */
  private applyFill(
    orderId: string,
    meta: SymbolMeta,
    fill: { price: bigint; qty: bigint; notional: bigint },
    fee: bigint,
    side: Side,
    type: 'MARKET' | 'LIMIT',
  ): ExecutionDTO {
    const order = this.store.orderByIdAny(orderId);
    if (!order) throw new Error(`order ${orderId} disappeared mid-fill`);
    const account = this.store.accountById(order.account_id);
    let usdtFree = parseDecimal(account.usdt_free);
    let usdtLocked = parseDecimal(account.usdt_locked);
    const holding = this.store.holding(account.id, meta.baseAsset);
    const baseQty = holding ? parseDecimal(holding.quantity) : 0n;
    const baseLocked = holding ? parseDecimal(holding.locked_quantity) : 0n;
    const avg = holding ? parseDecimal(holding.avg_cost) : 0n;
    const realized = holding ? parseDecimal(holding.realized_pnl) : 0n;

    let newBaseQty = baseQty;
    let newBaseLocked = baseLocked;
    let newAvg = avg;
    let newRealized = realized;
    let usdtTotalAfter: bigint;
    const cost = add(fill.notional, fee);

    if (side === 'BUY') {
      if (type === 'LIMIT') {
        usdtLocked = sub(usdtLocked, cost);
        if (usdtLocked < 0n) {
          usdtFree = add(usdtFree, usdtLocked);
          usdtLocked = 0n;
        }
      } else {
        usdtFree = sub(usdtFree, cost);
      }
      newBaseQty = add(baseQty, fill.qty);
      // Average cost includes fees, so realised P&L is net of everything paid.
      newAvg = newBaseQty > 0n ? div(add(mul(baseQty, avg), cost), newBaseQty) : 0n;
    } else {
      newBaseQty = sub(baseQty, fill.qty);
      if (newBaseQty < 0n) newBaseQty = 0n;
      if (type === 'LIMIT') {
        newBaseLocked = sub(baseLocked, fill.qty);
        if (newBaseLocked < 0n) newBaseLocked = 0n;
      }
      const proceeds = sub(fill.notional, fee);
      usdtFree = add(usdtFree, proceeds);
      newRealized = add(realized, sub(proceeds, mulFloor(avg, fill.qty)));
      if (newBaseQty === 0n) newAvg = 0n;
    }

    const executionId = crypto.randomUUID();
    const seq = this.store.nextExecutionSeq(orderId);
    this.store.insertExecution({
      id: executionId,
      order_id: orderId,
      account_id: account.id,
      symbol: order.symbol,
      side,
      price: fmt(fill.price, 8),
      quantity: fmt(fill.qty, 8),
      quote_notional: fmt(fill.notional, 8),
      fee: fmt(fee, 8),
      fee_asset: 'USDT',
      seq,
    });

    this.store.upsertHolding({
      account_id: account.id,
      asset: meta.baseAsset,
      symbol: order.symbol,
      quantity: fmt(newBaseQty, 8),
      locked_quantity: fmt(newBaseLocked, 8),
      avg_cost: fmt(newAvg, 8),
      realized_pnl: fmt(newRealized, 8),
    });

    // Rebalance the reservation now that part of the order has filled.
    const newFilled = add(parseDecimal(order.filled_quantity), fill.qty);
    const remainingQty = sub(parseDecimal(order.quantity), newFilled);
    if (type === 'LIMIT' && order.side === 'BUY' && remainingQty > 0n && order.price) {
      const desired = reservationForLimitBuy(remainingQty, parseDecimal(order.price), account.fee_bps);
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

    usdtTotalAfter = add(usdtFree, usdtLocked);
    this.store.updateAccount(account.id, { usdt_free: fmt(usdtFree, 8), usdt_locked: fmt(usdtLocked, 8) });

    const newFilledTotal = newFilled;
    const newQuote = add(parseDecimal(order.quote_notional), fill.notional);
    const newFee = add(parseDecimal(order.fee_paid), fee);
    const avgFill = div(newQuote, newFilledTotal);
    const isComplete = newFilledTotal >= parseDecimal(order.quantity);
    const status = isComplete ? 'FILLED' : 'PARTIALLY_FILLED';

    // Release any reservation left over on the final fill (rounding dust included).
    let lockedAfter = parseDecimal(order.locked_amount);
    if (isComplete && type === 'LIMIT') {
      if (order.side === 'BUY') {
        const accNow = this.store.accountById(account.id);
        const freeNow = parseDecimal(accNow.usdt_free);
        const lockedNow = parseDecimal(accNow.usdt_locked);
        this.store.updateAccount(account.id, { usdt_free: fmt(add(freeNow, lockedNow), 8), usdt_locked: '0' });
      } else {
        const h = this.store.holding(account.id, meta.baseAsset);
        if (h) this.store.upsertHolding({ ...h, locked_quantity: '0' });
      }
      lockedAfter = 0n;
    } else if (type === 'LIMIT' && order.side === 'BUY') {
      const accNow = this.store.accountById(account.id);
      lockedAfter = parseDecimal(accNow.usdt_locked);
    } else if (type === 'LIMIT' && order.side === 'SELL') {
      lockedAfter = remainingQty;
    } else {
      lockedAfter = 0n;
    }

    this.store.updateOrder(orderId, {
      status,
      filled_quantity: fmt(newFilledTotal, 8),
      avg_fill_price: fmt(avgFill, 8),
      quote_notional: fmt(newQuote, 8),
      fee_paid: fmt(newFee, 8),
      locked_amount: fmt(lockedAfter, 8),
      closed_at: isComplete ? new Date().toISOString() : null,
    });

    const balanceAfterUsdt = usdtTotalAfter;
    const label = `${side === 'BUY' ? 'Bought' : 'Sold'} ${fmt(fill.qty, meta.basePrecision)} ${meta.baseAsset} @ ${fmt(fill.price, meta.quotePrecision)}`;
    this.store.insertTransaction({
      accountId: account.id,
      type: side === 'BUY' ? 'TRADE_BUY' : 'TRADE_SELL',
      asset: 'USDT',
      amount: fmt(side === 'BUY' ? -fill.notional : fill.notional, 8),
      balanceAfter: fmt(balanceAfterUsdt, 8),
      orderId,
      executionId,
      note: label,
    });
    if (fee > 0n) {
      this.store.insertTransaction({
        accountId: account.id,
        type: 'FEE',
        asset: 'USDT',
        amount: fmt(-fee, 8),
        balanceAfter: fmt(balanceAfterUsdt, 8),
        orderId,
        executionId,
        note: `Simulated fee ${(account.fee_bps / 100).toFixed(2)}% on ${fmt(fill.notional, 2)} USDT`,
      });
    }
    this.store.insertTransaction({
      accountId: account.id,
      type: side === 'BUY' ? 'TRADE_BUY' : 'TRADE_SELL',
      asset: meta.baseAsset,
      amount: fmt(side === 'BUY' ? fill.qty : -fill.qty, 8),
      balanceAfter: fmt(newBaseQty, 8),
      orderId,
      executionId,
      note: label,
    });

    return {
      id: executionId,
      orderId,
      symbol: order.symbol,
      side,
      price: fmt(fill.price, 8),
      quantity: fmt(fill.qty, 8),
      quoteNotional: fmt(fill.notional, 8),
      fee: fmt(fee, 8),
      feeAsset: 'USDT',
      seq,
      createdAt: new Date().toISOString(),
    };
  }

  private recordRejected(account: AccountRow, req: RejectRequest, code: string, message: string, _meta: SymbolMeta): void {
    this.store.tx(() => {
      this.recordRejectedTx(account, req, code, message, _meta);
    });
  }

  private recordRejectedTx(
    account: AccountRow,
    req: RejectRequest,
    code: string,
    message: string,
    _meta: SymbolMeta,
  ): void {
    if (this.store.orderByClientId(account.id, req.clientOrderId)) return;
    this.store.insertOrder({
      id: crypto.randomUUID(),
      account_id: account.id,
      client_order_id: req.clientOrderId,
      symbol: req.symbol,
      side: req.side,
      type: req.type,
      status: 'REJECTED',
      quantity: fmt(req.quantity, 8),
      price: req.price !== null ? fmt(req.price, 8) : null,
      filled_quantity: '0',
      avg_fill_price: null,
      quote_notional: '0',
      fee_paid: '0',
      locked_amount: '0',
      locked_asset: null,
      reject_reason: `${code}: ${message}`,
      closed_at: new Date().toISOString(),
    });
  }

  async cancelOrder(userId: string, orderId: string) {
    const account = this.account(userId);
    const order = this.store.orderById(account.id, orderId);
    if (!order) throw new ApiError(404, 'ORDER_NOT_FOUND', 'That order does not exist.');
    if (order.status !== 'NEW' && order.status !== 'PARTIALLY_FILLED') {
      throw new ApiError(409, 'ORDER_NOT_OPEN', `This order is already ${order.status.toLowerCase()}.`);
    }
    const meta = await this.metaFor(order.symbol);

    this.store.tx(() => {
      const acc = this.store.accountById(account.id);
      const locked = parseDecimal(order.locked_amount);
      if (order.locked_asset === 'USDT' && locked > 0n) {
        const free = parseDecimal(acc.usdt_free);
        const lockedUsdt = parseDecimal(acc.usdt_locked);
        const release = min(locked, lockedUsdt);
        this.store.updateAccount(account.id, {
          usdt_free: fmt(add(free, release), 8),
          usdt_locked: fmt(sub(lockedUsdt, release), 8),
        });
      } else if (order.locked_asset === meta.baseAsset && locked > 0n) {
        const h = this.store.holding(account.id, meta.baseAsset);
        if (h) {
          const newLocked = sub(parseDecimal(h.locked_quantity), locked);
          this.store.upsertHolding({ ...h, locked_quantity: fmt(newLocked < 0n ? 0n : newLocked, 8) });
        }
      }
      this.store.updateOrder(order.id, { status: 'CANCELED', locked_amount: '0', closed_at: new Date().toISOString() });
    });

    const after = await this.summary(userId);
    return { order: this.orderDto(this.store.orderById(account.id, orderId)!), ...after };
  }

  /** Background limit-order matching against live order-book depth. */
  async matchOpenOrders(): Promise<number> {
    const open = this.store.allOpenOrders().filter((o) => o.type === 'LIMIT');
    if (!open.length) return 0;
    let filled = 0;
    const bySymbol = new Map<string, OrderRow[]>();
    for (const order of open) {
      const list = bySymbol.get(order.symbol) ?? [];
      list.push(order);
      bySymbol.set(order.symbol, list);
    }
    for (const [symbol, orders] of bySymbol) {
      let meta: SymbolMeta | null = null;
      let book: { bids: { price: bigint; qty: bigint }[]; asks: { price: bigint; qty: bigint }[] } | null = null;
      try {
        meta = await this.config.market.getSymbolMeta(symbol);
        const depth = await this.config.market.getDepth(symbol, 100);
        book = binance.toBook(depth);
      } catch {
        continue; // market data unavailable: leave orders untouched rather than invent a fill
      }
      if (!meta || !book) continue;
      for (const order of orders) {
        const current = this.store.orderById(order.account_id, order.id);
        if (!current || (current.status !== 'NEW' && current.status !== 'PARTIALLY_FILLED')) continue;
        const remaining = sub(parseDecimal(current.quantity), parseDecimal(current.filled_quantity));
        if (remaining <= 0n) continue;
        const limitPrice = current.price ? parseDecimal(current.price) : undefined;
        const plan = planFills({
          side: current.side,
          quantity: remaining,
          book,
          feeBps: this.store.accountById(current.account_id).fee_bps,
          slippageBps: this.store.accountById(current.account_id).slippage_bps,
          limitPrice,
        });
        if (!plan.fills.length) continue;
        this.store.tx(() => {
          for (const fill of plan.fills) {
            const fee = feeFor(fill.notional, this.store.accountById(current.account_id).fee_bps);
            this.applyFill(current.id, meta!, fill, fee, current.side, 'LIMIT');
          }
        });
        filled += plan.fills.length;
      }
    }
    return filled;
  }

  // -------------------------------------------------------------- settings --

  async resetAccount(userId: string, input: Partial<ResetAccountRequest>) {
    const account = this.account(userId);
    let initialBalance: bigint;
    try {
      initialBalance = parseDecimal(String(input.initialBalance ?? this.config.initialBalance));
    } catch {
      throw new ApiError(400, 'INVALID_BALANCE', 'Enter a valid starting balance.');
    }
    if (initialBalance < parseDecimal('100')) throw new ApiError(400, 'INVALID_BALANCE', 'Starting balance must be at least 100 USDT.');
    if (initialBalance > parseDecimal('10000000')) throw new ApiError(400, 'INVALID_BALANCE', 'Starting balance cannot exceed 10,000,000 USDT.');
    const feeBps = Number(input.feeBps ?? account.fee_bps);
    const slippageBps = Number(input.slippageBps ?? account.slippage_bps);
    if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > MAX_FEE_BPS) {
      throw new ApiError(400, 'INVALID_FEE', `Fee must be between 0 and ${(MAX_FEE_BPS / 100).toFixed(2)}%.`);
    }
    if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > MAX_SLIPPAGE_BPS) {
      throw new ApiError(400, 'INVALID_SLIPPAGE', `Slippage must be between 0 and ${(MAX_SLIPPAGE_BPS / 100).toFixed(2)}%.`);
    }
    this.store.resetAccount(account.id, {
      initialBalance: fmt(initialBalance, 8),
      feeBps,
      slippageBps,
      day: this.today,
    });
    const after = await this.summary(userId);
    return { reset: true, ...after };
  }

  async updateSettings(userId: string, input: Partial<SettingsRequest>) {
    const account = this.account(userId);
    const feeBps = Number(input.feeBps ?? account.fee_bps);
    const slippageBps = Number(input.slippageBps ?? account.slippage_bps);
    if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > MAX_FEE_BPS) {
      throw new ApiError(400, 'INVALID_FEE', `Fee must be between 0 and ${(MAX_FEE_BPS / 100).toFixed(2)}%.`);
    }
    if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > MAX_SLIPPAGE_BPS) {
      throw new ApiError(400, 'INVALID_SLIPPAGE', `Slippage must be between 0 and ${(MAX_SLIPPAGE_BPS / 100).toFixed(2)}%.`);
    }
    this.store.updateAccount(account.id, { fee_bps: feeBps, slippage_bps: slippageBps });
    return this.summary(userId);
  }

  // ----------------------------------------------------------------- lists --

  listOrders(userId: string, status: 'open' | 'all', limit = 200): OrderDTO[] {
    const account = this.account(userId);
    const rows = status === 'open' ? this.store.openOrders(account.id) : this.store.orders(account.id, Math.min(Math.max(limit, 1), 500));
    return rows.map((row) => this.orderDto(row));
  }

  listExecutions(userId: string, limit = 200): ExecutionDTO[] {
    const account = this.account(userId);
    return this.store.executions(account.id, Math.min(Math.max(limit, 1), 500)).map((row) => this.executionDto(row));
  }

  listTransactions(userId: string, limit = 300): TransactionDTO[] {
    const account = this.account(userId);
    return this.store.transactions(account.id, Math.min(Math.max(limit, 1), 500)).map((row) => ({
      id: row.id,
      type: row.type,
      asset: row.asset,
      amount: row.amount,
      balanceAfter: row.balance_after,
      orderId: row.order_id,
      executionId: row.execution_id,
      note: row.note,
      createdAt: row.created_at,
    }));
  }

  // ------------------------------------------------------------- watchlist --

  async addWatch(userId: string, symbol: string) {
    const account = this.account(userId);
    const meta = await this.metaFor(symbol.toUpperCase());
    if (this.store.watchlist(account.id).length >= 40) throw new ApiError(400, 'WATCHLIST_FULL', 'A watchlist holds up to 40 pairs.');
    this.store.addWatch(account.id, meta.symbol);
    return { watchlist: this.store.watchlist(account.id) };
  }

  removeWatch(userId: string, symbol: string) {
    const account = this.account(userId);
    this.store.removeWatch(account.id, symbol.toUpperCase());
    return { watchlist: this.store.watchlist(account.id) };
  }

  // ------------------------------------------------------------- internals --

  private async metaFor(symbol: string): Promise<SymbolMeta> {
    let meta: SymbolMeta | null = null;
    try {
      meta = await this.config.market.getSymbolMeta(symbol);
    } catch (error) {
      throw new ApiError(
        503,
        'MARKET_DATA_UNAVAILABLE',
        `Binance market data is unreachable, so ${symbol} cannot be validated. ${error instanceof Error ? error.message : ''}`.trim(),
      );
    }
    if (!meta) throw new ApiError(400, 'INVALID_SYMBOL', `${symbol} is not an active USDT spot pair on Binance.`);
    return meta;
  }
}
