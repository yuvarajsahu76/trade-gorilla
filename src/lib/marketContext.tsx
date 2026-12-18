import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { SymbolMeta, Timeframe } from '../../shared/types';
import { marketStream, type StreamState } from './market';

interface MarketApi extends StreamState {
  symbol: string;
  timeframe: Timeframe;
  setSymbol: (symbol: string) => void;
  setTimeframe: (timeframe: Timeframe) => void;
  meta: SymbolMeta | null;
  symbols: SymbolMeta[];
}

const MarketCtx = createContext<MarketApi | null>(null);

export function MarketProvider({ children, symbols }: { children: ReactNode; symbols: SymbolMeta[] }) {
  const [state, setState] = useState<StreamState>(marketStream.current);
  const [symbol, setSymbolState] = useState(() => {
    const stored = typeof window !== 'undefined' ? window.localStorage.getItem('tradegorilla.symbol') : null;
    return stored && /^[A-Z0-9]{5,24}$/.test(stored) ? stored : 'BTCUSDT';
  });
  const [timeframe, setTimeframeState] = useState<Timeframe>('1m');

  useEffect(() => {
    const unsubscribe = marketStream.subscribe(setState);
    marketStream.start();
    marketStream.setSymbol(symbol);
    return () => {
      unsubscribe();
      marketStream.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setSymbol = (next: string) => {
    setSymbolState(next);
    marketStream.setSymbol(next);
    try {
      window.localStorage.setItem('tradegorilla.symbol', next);
    } catch {
      /* ignore */
    }
  };

  const setTimeframe = (next: Timeframe) => {
    setTimeframeState(next);
    marketStream.setTimeframe(next);
  };

  const value = useMemo<MarketApi>(
    () => ({
      ...state,
      symbol,
      timeframe,
      setSymbol,
      setTimeframe,
      meta: symbols.find((s) => s.symbol === symbol) ?? null,
      symbols,
    }),
    [state, symbol, timeframe, symbols],
  );

  return <MarketCtx.Provider value={value}>{children}</MarketCtx.Provider>;
}

export function useMarket(): MarketApi {
  const ctx = useContext(MarketCtx);
  if (!ctx) throw new Error('useMarket must be used inside MarketProvider');
  return ctx;
}
