import type {
  AccountDTO,
  AccountSnapshot,
  ExecutionDTO,
  HoldingDTO,
  OrderDTO,
  PlaceOrderResponse,
  PortfolioSummary,
  SettingsRequest,
  TransactionDTO,
} from '../../shared/types';
import { getToken } from './auth';
import { ApiClientError } from './errors';
import { localEngine } from './localEngine';
import { STATIC_MODE } from './mode';

export { ApiClientError };

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (init.body) headers['Content-Type'] = 'application/json';
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let response: Response;
  try {
    response = await fetch(path, { ...init, headers });
  } catch {
    throw new ApiClientError(0, 'NETWORK', 'Cannot reach the Trade Gorilla server. Check that it is running.');
  }
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }
  if (!response.ok) {
    const error = body as { error?: string; code?: string } | null;
    throw new ApiClientError(response.status, error?.code ?? 'ERROR', error?.error ?? `Request failed (${response.status})`);
  }
  return body as T;
}

export interface PlaceOrderInput {
  clientOrderId: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  type: 'MARKET' | 'LIMIT';
  quantity: string;
  price?: string;
}

export interface ApiSurface {
  bootstrap(): Promise<AccountSnapshot>;
  summary(): Promise<{ summary: PortfolioSummary; holdings: HoldingDTO[]; account: AccountDTO }>;
  orders(status?: 'open' | 'all', limit?: number): Promise<{ orders: OrderDTO[] }>;
  executions(limit?: number): Promise<{ executions: ExecutionDTO[] }>;
  transactions(limit?: number): Promise<{ transactions: TransactionDTO[] }>;
  placeOrder(payload: PlaceOrderInput): Promise<PlaceOrderResponse & { duplicate: boolean }>;
  cancelOrder(id: string): Promise<{ order: OrderDTO; summary: PortfolioSummary; holdings: HoldingDTO[]; account: AccountDTO }>;
  resetAccount(payload: { initialBalance: string; feeBps: number; slippageBps: number }): Promise<{
    reset: boolean;
    summary: PortfolioSummary;
    holdings: HoldingDTO[];
    account: AccountDTO;
  }>;
  saveSettings(payload: SettingsRequest): Promise<{ summary: PortfolioSummary; holdings: HoldingDTO[]; account: AccountDTO }>;
  addWatch(symbol: string): Promise<{ watchlist: string[] }>;
  removeWatch(symbol: string): Promise<{ watchlist: string[] }>;
  health(): Promise<{ ok: boolean; binance: { rest: boolean; latencyMs: number | null; lastError: string | null }; db: { ok: boolean; mode: string }; symbols: number }>;
  tickers(): Promise<{ tickers: { symbol: string; lastPrice: string; priceChangePercent: string; high: string; low: string; quoteVolume: string }[] }>;
  /** Static build only: fetch the filters for a pair the first time it is used. */
  ensureSymbol(symbol: string): Promise<unknown>;
}

const serverApi: ApiSurface = {
  bootstrap: () => request<AccountSnapshot>('/api/bootstrap'),
  summary: () => request<{ summary: PortfolioSummary; holdings: HoldingDTO[]; account: AccountDTO }>('/api/summary'),
  orders: (status = 'all', limit = 200) => request<{ orders: OrderDTO[] }>(`/api/orders?status=${status}&limit=${limit}`),
  executions: (limit = 200) => request<{ executions: ExecutionDTO[] }>(`/api/executions?limit=${limit}`),
  transactions: (limit = 300) => request<{ transactions: TransactionDTO[] }>(`/api/transactions?limit=${limit}`),
  placeOrder: (payload) => request<PlaceOrderResponse & { duplicate: boolean }>('/api/orders', { method: 'POST', body: JSON.stringify(payload) }),
  cancelOrder: (id) =>
    request<{ order: OrderDTO; summary: PortfolioSummary; holdings: HoldingDTO[]; account: AccountDTO }>(`/api/orders/${id}/cancel`, { method: 'POST' }),
  resetAccount: (payload) =>
    request<{ reset: boolean; summary: PortfolioSummary; holdings: HoldingDTO[]; account: AccountDTO }>('/api/account/reset', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  saveSettings: (payload) =>
    request<{ summary: PortfolioSummary; holdings: HoldingDTO[]; account: AccountDTO }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  addWatch: (symbol) => request<{ watchlist: string[] }>('/api/watchlist', { method: 'POST', body: JSON.stringify({ symbol }) }),
  removeWatch: (symbol) => request<{ watchlist: string[] }>(`/api/watchlist/${encodeURIComponent(symbol)}`, { method: 'DELETE' }),
  health: () =>
    request<{ ok: boolean; binance: { rest: boolean; latencyMs: number | null; lastError: string | null }; db: { ok: boolean; mode: string }; symbols: number }>(
      '/api/health',
    ),
  tickers: () =>
    request<{ tickers: { symbol: string; lastPrice: string; priceChangePercent: string; high: string; low: string; quoteVolume: string }[] }>('/api/ticker'),
  ensureSymbol: async () => null,
};

/** The browser-only build: the same surface, served by the in-browser engine. */
const browserApi = localEngine as unknown as ApiSurface;

export const api: ApiSurface = STATIC_MODE ? browserApi : serverApi;
