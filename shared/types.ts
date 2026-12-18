export type Side = 'BUY' | 'SELL';
export type OrderType = 'MARKET' | 'LIMIT';
export type OrderStatus = 'NEW' | 'PARTIALLY_FILLED' | 'FILLED' | 'CANCELED' | 'EXPIRED' | 'REJECTED';

export interface SymbolMeta {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  tickSize: string;
  stepSize: string;
  minQty: string;
  maxQty: string | null;
  minNotional: string;
  basePrecision: number;
  quotePrecision: number;
}

export interface Level {
  price: string;
  qty: string;
}

export interface BookSnapshot {
  symbol: string;
  bids: Level[];
  asks: Level[];
  fetchedAt: number;
}

export interface AccountDTO {
  id: string;
  userId: string;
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

export interface HoldingDTO {
  asset: string;
  symbol: string;
  quantity: string;
  lockedQuantity: string;
  avgCost: string;
  realizedPnl: string;
  markPrice: string | null;
  marketValue: string | null;
  unrealizedPnl: string | null;
  unrealizedPct: number | null;
  allocationPct: number | null;
  priceStale: boolean;
}

export interface OrderDTO {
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
  rejectReason: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface ExecutionDTO {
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

export interface TransactionDTO {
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

export interface PortfolioSummary {
  equity: string;
  usdtTotal: string;
  usdtFree: string;
  usdtLocked: string;
  investedValue: string;
  realizedPnl: string;
  unrealizedPnl: string;
  todayPnl: string;
  todayPct: number | null;
  totalPnl: string;
  totalPnlPct: number | null;
  initialBalance: string;
  /** Symbols whose mark price was unavailable at summary time (valued at cost basis). */
  unpricedSymbols: string[];
}

export interface AccountSnapshot {
  account: AccountDTO;
  summary: PortfolioSummary;
  holdings: HoldingDTO[];
  openOrders: OrderDTO[];
  recentExecutions: ExecutionDTO[];
  watchlist: string[];
  symbols: SymbolMeta[];
  prices: Record<string, string>;
  serverTime: number;
  mode: 'local' | 'supabase' | 'browser';
  authMode: 'local' | 'supabase';
  tz: string;
}

export interface PlaceOrderRequest {
  clientOrderId: string;
  symbol: string;
  side: Side;
  type: OrderType;
  quantity: string;
  price?: string;
  /** Optional guard: reject if the estimated average price differs from this by more than this many bps. */
  maxSlippageBps?: number;
}

export interface ApiError {
  error: string;
  code: string;
  detail?: string;
}

export interface PlaceOrderResponse {
  order: OrderDTO;
  executions: ExecutionDTO[];
  summary: PortfolioSummary;
  account: AccountDTO;
  holdings: HoldingDTO[];
  warnings: string[];
}

export interface ResetAccountRequest {
  initialBalance: string;
  feeBps: number;
  slippageBps: number;
}

export interface SettingsRequest {
  feeBps: number;
  slippageBps: number;
}

export interface HealthResponse {
  ok: boolean;
  binance: { rest: boolean; latencyMs: number | null; lastError: string | null };
  db: { ok: boolean; mode: 'local' | 'supabase' };
  symbols: number;
  serverTime: number;
}

export type ConnStatus = 'LIVE' | 'DELAYED' | 'OFFLINE';

export interface TickerEvent {
  symbol: string;
  lastPrice: string;
  priceChange: string;
  priceChangePercent: string;
  high: string;
  low: string;
  volume: string;
  quoteVolume: string;
  eventTime: number;
}

export interface MiniTicker {
  symbol: string;
  close: string;
  open: string;
  priceChangePercent: string;
  high: string;
  low: string;
  volume: string;
  quoteVolume: string;
  eventTime: number;
}

export interface TradeEvent {
  id: number;
  price: string;
  qty: string;
  time: number;
  isBuyerMaker: boolean;
}

export interface DepthEvent {
  symbol: string;
  bids: [string, string][];
  asks: [string, string][];
  eventTime: number;
}

export interface KlineEvent {
  symbol: string;
  interval: string;
  openTime: number;
  closeTime: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  isClosed: boolean;
}

export type Timeframe = '1m' | '5m' | '15m' | '1h' | '4h' | '1d';
