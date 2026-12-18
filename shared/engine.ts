import type { Side, SymbolMeta } from './types.ts';
import {
  BPS_DENOMINATOR,
  ceilDiv,
  DecimalError,
  floorDiv,
  formatDecimal,
  min,
  mul,
  mulBpsCeil,
  parseDecimal,
  roundDiv,
} from './money.ts';

export interface Level {
  price: bigint;
  qty: bigint;
}

export interface Book {
  bids: Level[];
  asks: Level[];
}

export interface FillPlan {
  fills: { price: bigint; qty: bigint; notional: bigint }[];
  filledQty: bigint;
  notional: bigint;
  fee: bigint;
  remaining: bigint;
  /** True when the book ran out of eligible liquidity before the order was filled. */
  exhausted: boolean;
}

export type ValidationCode =
  | 'INVALID_QUANTITY'
  | 'BELOW_MIN_QTY'
  | 'ABOVE_MAX_QTY'
  | 'STEP_SIZE'
  | 'INVALID_PRICE'
  | 'TICK_SIZE'
  | 'MIN_NOTIONAL'
  | 'INSUFFICIENT_BALANCE'
  | 'INSUFFICIENT_HOLDINGS'
  | 'NO_LIQUIDITY'
  | 'MARKET_DATA_UNAVAILABLE'
  | 'INVALID_SYMBOL';

export interface ValidationError {
  ok: false;
  code: ValidationCode;
  message: string;
}

export type Validation = { ok: true } | ValidationError;

const OK: Validation = { ok: true };

export function fail(code: ValidationCode, message: string): ValidationError {
  return { ok: false, code, message };
}

/** Simulated fee in quote units: notional * bps / 10000, rounded up. */
export function feeFor(notional: bigint, feeBps: number): bigint {
  if (feeBps <= 0) return 0n;
  return mulBpsCeil(notional, feeBps);
}

/**
 * Adverse slippage applied on top of the real order-book price for a level.
 * Buys pay up, sells receive less. Rounds against the trader.
 */
export function applySlippage(price: bigint, side: Side, slippageBps: number): bigint {
  if (!slippageBps) return price;
  return side === 'BUY'
    ? ceilDiv(price * BigInt(10000 + slippageBps), BPS_DENOMINATOR)
    : floorDiv(price * BigInt(10000 - slippageBps), BPS_DENOMINATOR);
}

function sortLevels(levels: Level[], side: Side): Level[] {
  const copy = levels.filter((l) => l.price > 0n && l.qty > 0n);
  copy.sort((a, b) => (side === 'BUY' ? (a.price < b.price ? -1 : a.price > b.price ? 1 : 0) : a.price > b.price ? -1 : a.price < b.price ? 1 : 0));
  return copy;
}

/**
 * Walk the book and produce the fills a market order (or a marketable limit order)
 * would get. Limit orders stop at their limit price; a buy never pays above it and a
 * sell never receives below it. Never invents a price and never fills more than the
 * book shows.
 */
export function planFills(params: {
  side: Side;
  quantity: bigint;
  book: Book;
  feeBps: number;
  slippageBps: number;
  limitPrice?: bigint;
}): FillPlan {
  const { side, quantity, book, feeBps, slippageBps, limitPrice } = params;
  const levels = sortLevels(side === 'BUY' ? book.asks : book.bids, side);
  const fills: FillPlan['fills'] = [];
  let remaining = quantity;
  let notional = 0n;

  for (const level of levels) {
    if (remaining <= 0n) break;
    const price = applySlippage(level.price, side, slippageBps);
    if (limitPrice !== undefined) {
      if (side === 'BUY' && price > limitPrice) break;
      if (side === 'SELL' && price < limitPrice) break;
    }
    const take = min(remaining, level.qty);
    if (take <= 0n) continue;
    const fillNotional = mul(take, price);
    if (fillNotional <= 0n) continue;
    fills.push({ price, qty: take, notional: fillNotional });
    notional += fillNotional;
    remaining -= take;
  }

  return {
    fills,
    filledQty: quantity - remaining,
    notional,
    fee: feeFor(notional, feeBps),
    remaining,
    exhausted: remaining > 0n,
  };
}

/** VWAP of a plan, or null when nothing filled. */
export function averagePrice(plan: FillPlan): bigint | null {
  if (plan.filledQty === 0n) return null;
  return roundDiv(plan.notional * 10n ** 8n, plan.filledQty);
}

export function validateQuantity(meta: SymbolMeta, quantity: bigint): Validation {
  if (quantity <= 0n) return fail('INVALID_QUANTITY', 'Quantity must be greater than zero.');
  const step = parseDecimal(meta.stepSize);
  const minQty = parseDecimal(meta.minQty);
  if (quantity < minQty) {
    return fail('BELOW_MIN_QTY', `Minimum quantity for ${meta.symbol} is ${meta.minQty} ${meta.baseAsset}.`);
  }
  if (meta.maxQty) {
    const maxQty = parseDecimal(meta.maxQty);
    if (maxQty > 0n && quantity > maxQty) {
      return fail('ABOVE_MAX_QTY', `Maximum quantity for ${meta.symbol} is ${meta.maxQty} ${meta.baseAsset}.`);
    }
  }
  if (step > 0n && quantity % step !== 0n) {
    return fail('STEP_SIZE', `Quantity must be a multiple of ${meta.stepSize} ${meta.baseAsset}.`);
  }
  return OK;
}

export function validatePrice(meta: SymbolMeta, price: bigint): Validation {
  if (price <= 0n) return fail('INVALID_PRICE', 'Limit price must be greater than zero.');
  const tick = parseDecimal(meta.tickSize);
  if (tick > 0n && price % tick !== 0n) {
    return fail('TICK_SIZE', `Price must be a multiple of ${meta.tickSize}.`);
  }
  return OK;
}

export function validateNotional(meta: SymbolMeta, quantity: bigint, price: bigint): Validation {
  const minNotional = parseDecimal(meta.minNotional);
  if (minNotional <= 0n) return OK;
  const notional = mul(quantity, price);
  if (notional < minNotional) {
    return fail(
      'MIN_NOTIONAL',
      `Order value must be at least ${meta.minNotional} USDT (this order is ${formatDecimal(notional, { maxDecimals: 2 })} USDT).`,
    );
  }
  return OK;
}

/** Quote amount a limit buy must lock: quantity * limit price plus the fee at that price. */
export function reservationForLimitBuy(quantity: bigint, limitPrice: bigint, feeBps: number): bigint {
  const notional = mul(quantity, limitPrice);
  return notional + feeFor(notional, feeBps);
}

/** Human-readable reason for a rejected plan, used when nothing could be filled. */
export function describeEmptyPlan(side: Side, book: Book): string {
  const levels = side === 'BUY' ? book.asks : book.bids;
  if (!levels.length) {
    return `No ${side === 'BUY' ? 'asks' : 'bids'} in the current order book for this pair.`;
  }
  return 'No eligible liquidity at or better than your limit price right now.';
}

export function safeParse(value: string, field: string): bigint {
  try {
    return parseDecimal(value);
  } catch (error) {
    if (error instanceof DecimalError) throw new DecimalError(`${field}: ${error.message}`);
    throw error;
  }
}
