import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AccountDTO, AccountSnapshot, HoldingDTO, PlaceOrderResponse, PortfolioSummary, SettingsRequest } from '../../shared/types';
import { api, ApiClientError } from './api';

interface AccountApi {
  snapshot: AccountSnapshot | null;
  loading: boolean;
  error: string | null;
  lastSyncedAt: number | null;
  refresh: (quiet?: boolean) => Promise<void>;
  placeOrder: (payload: {
    clientOrderId: string;
    symbol: string;
    side: 'BUY' | 'SELL';
    type: 'MARKET' | 'LIMIT';
    quantity: string;
    price?: string;
  }) => Promise<PlaceOrderResponse & { duplicate: boolean }>;
  cancelOrder: (id: string) => Promise<void>;
  resetAccount: (payload: { initialBalance: string; feeBps: number; slippageBps: number }) => Promise<void>;
  saveSettings: (payload: SettingsRequest) => Promise<void>;
  addWatch: (symbol: string) => Promise<void>;
  removeWatch: (symbol: string) => Promise<void>;
}

const AccountCtx = createContext<AccountApi | null>(null);

export function AccountProvider({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<AccountSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const inFlight = useRef(false);

  const refresh = useCallback(async (quiet = false) => {
    if (inFlight.current) return;
    inFlight.current = true;
    if (!quiet) setLoading(true);
    try {
      const next = await api.bootstrap();
      setSnapshot(next);
      setError(null);
      setLastSyncedAt(Date.now());
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not load your paper account.');
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(true), 5000);
    return () => clearInterval(timer);
  }, [refresh]);

  const apply = useCallback(
    (patch: { summary?: PortfolioSummary; holdings?: HoldingDTO[]; account?: AccountDTO }) => {
      setSnapshot((current) => {
        if (!current) return current;
        return {
          ...current,
          summary: patch.summary ?? current.summary,
          holdings: patch.holdings ?? current.holdings,
          account: patch.account ?? current.account,
        };
      });
    },
    [],
  );

  const placeOrder = useCallback<AccountApi['placeOrder']>(
    async (payload) => {
      const response = await api.placeOrder(payload);
      apply(response);
      void refresh(true);
      return response;
    },
    [apply, refresh],
  );

  const cancelOrder = useCallback<AccountApi['cancelOrder']>(
    async (id) => {
      const response = await api.cancelOrder(id);
      apply(response);
      void refresh(true);
    },
    [apply, refresh],
  );

  const resetAccount = useCallback<AccountApi['resetAccount']>(
    async (payload) => {
      const response = await api.resetAccount(payload);
      apply(response);
      void refresh(true);
    },
    [apply, refresh],
  );

  const saveSettings = useCallback<AccountApi['saveSettings']>(
    async (payload) => {
      const response = await api.saveSettings(payload);
      apply(response);
      void refresh(true);
    },
    [apply, refresh],
  );

  const addWatch = useCallback<AccountApi['addWatch']>(
    async (symbol) => {
      const response = await api.addWatch(symbol);
      setSnapshot((current) => (current ? { ...current, watchlist: response.watchlist } : current));
    },
    [],
  );

  const removeWatch = useCallback<AccountApi['removeWatch']>(
    async (symbol) => {
      const response = await api.removeWatch(symbol);
      setSnapshot((current) => (current ? { ...current, watchlist: response.watchlist } : current));
    },
    [],
  );

  const value = useMemo<AccountApi>(
    () => ({ snapshot, loading, error, lastSyncedAt, refresh, placeOrder, cancelOrder, resetAccount, saveSettings, addWatch, removeWatch }),
    [snapshot, loading, error, lastSyncedAt, refresh, placeOrder, cancelOrder, resetAccount, saveSettings, addWatch, removeWatch],
  );

  return <AccountCtx.Provider value={value}>{children}</AccountCtx.Provider>;
}

export function useAccount(): AccountApi {
  const ctx = useContext(AccountCtx);
  if (!ctx) throw new Error('useAccount must be used inside AccountProvider');
  return ctx;
}
