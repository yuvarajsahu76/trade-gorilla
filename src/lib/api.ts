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

export class ApiClientError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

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

export const api = {
  bootstrap: () => request<AccountSnapshot>('/api/bootstrap'),
  summary: () => request<{ summary: PortfolioSummary; holdings: HoldingDTO[]; account: AccountDTO }>('/api/summary'),
  orders: (status: 'open' | 'all' = 'all', limit = 200) =>
    request<{ orders: OrderDTO[] }>(`/api/orders?status=${status}&limit=${limit}`),
  executions: (limit = 200) => request<{ executions: ExecutionDTO[] }>(`/api/executions?limit=${limit}`),
  transactions: (limit = 300) => request<{ transactions: TransactionDTO[] }>(`/api/transactions?limit=${limit}`),
  placeOrder: (payload: {
    clientOrderId: string;
    symbol: string;
    side: 'BUY' | 'SELL';
    type: 'MARKET' | 'LIMIT';
    quantity: string;
    price?: string;
  }) => request<PlaceOrderResponse & { duplicate: boolean }>('/api/orders', { method: 'POST', body: JSON.stringify(payload) }),
  cancelOrder: (id: string) =>
    request<{ order: OrderDTO; summary: PortfolioSummary; holdings: HoldingDTO[]; account: AccountDTO }>(`/api/orders/${id}/cancel`, {
      method: 'POST',
    }),
  resetAccount: (payload: { initialBalance: string; feeBps: number; slippageBps: number }) =>
    request<{ reset: boolean; summary: PortfolioSummary; holdings: HoldingDTO[]; account: AccountDTO }>('/api/account/reset', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  saveSettings: (payload: SettingsRequest) =>
    request<{ summary: PortfolioSummary; holdings: HoldingDTO[]; account: AccountDTO }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  addWatch: (symbol: string) =>
    request<{ watchlist: string[] }>('/api/watchlist', { method: 'POST', body: JSON.stringify({ symbol }) }),
  removeWatch: (symbol: string) => request<{ watchlist: string[] }>(`/api/watchlist/${encodeURIComponent(symbol)}`, { method: 'DELETE' }),
  health: () =>
    request<{ ok: boolean; binance: { rest: boolean; latencyMs: number | null; lastError: string | null }; db: { ok: boolean; mode: string }; symbols: number }>(
      '/api/health',
    ),
  tickers: () =>
    request<{ tickers: { symbol: string; lastPrice: string; priceChangePercent: string; high: string; low: string; quoteVolume: string }[] }>(
      '/api/ticker',
    ),
};
