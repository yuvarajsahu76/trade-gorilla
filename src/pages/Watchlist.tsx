import { useMemo, useState } from 'react';
import { useAccount } from '../lib/store';
import { useMarket } from '../lib/marketContext';
import { fmtPrice, fmtUsd } from '../lib/format';
import { useToast } from '../lib/toast';
import { Card, CardHeader, EmptyState } from '../components/ui';

export function Watchlist() {
  const { snapshot, addWatch, removeWatch } = useAccount();
  const { mini, symbols, setSymbol } = useMarket();
  const toast = useToast();
  const [query, setQuery] = useState('');

  const watched = snapshot?.watchlist ?? [];
  const watchedSet = new Set(watched);

  const suggestions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return symbols.filter((s) => !watchedSet.has(s.symbol) && s.symbol.toLowerCase().includes(q)).slice(0, 8);
  }, [query, symbols, watched.join(',')]);

  const openTrade = (symbol: string) => {
    setSymbol(symbol);
    window.location.hash = '#/trade';
  };

  const add = async (symbol: string) => {
    try {
      await addWatch(symbol);
      setQuery('');
      toast.push('success', `${symbol} added to watchlist`);
    } catch {
      toast.push('error', 'Could not add pair');
    }
  };

  const remove = async (symbol: string) => {
    try {
      await removeWatch(symbol);
      toast.push('info', `${symbol} removed`);
    } catch {
      toast.push('error', 'Could not remove pair');
    }
  };

  return (
    <div className="space-y-3">
      <Card>
        <CardHeader title="Watchlist" subtitle={`${watched.length} of 40 pairs`} />
        <div className="border-b border-ink-100 px-3 py-2 sm:px-4">
          <div className="relative">
            <input
              className="field"
              placeholder="Add a pair — try BTC, ETH, SOL…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="Search pairs to add"
            />
            {suggestions.length ? (
              <div className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-lg border border-ink-200 bg-white shadow-lg">
                {suggestions.map((meta) => (
                  <button
                    key={meta.symbol}
                    type="button"
                    onClick={() => void add(meta.symbol)}
                    className="flex w-full items-center justify-between px-3 py-2 text-left text-[12.5px] hover:bg-ink-50"
                  >
                    <span className="font-medium text-ink-900">
                      {meta.baseAsset}
                      <span className="text-[11px] font-normal text-ink-400">/USDT</span>
                    </span>
                    <span className="text-ink-500">{mini[meta.symbol] ? fmtPrice(mini[meta.symbol].close, meta.quotePrecision) : 'add +'}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </div>

        {watched.length === 0 ? (
          <EmptyState title="Your watchlist is empty" detail="Search above to add USDT pairs. Watchlist prices update live from the Binance stream." />
        ) : (
          <div className="divide-y divide-ink-100">
            {watched.map((symbol) => {
              const meta = symbols.find((s) => s.symbol === symbol);
              const ticker = mini[symbol];
              const change = ticker ? Number(ticker.priceChangePercent) : null;
              const holding = snapshot?.holdings.find((h) => h.symbol === symbol);
              return (
                <div key={symbol} className="flex items-center justify-between gap-3 px-3 py-2.5 sm:px-4">
                  <button type="button" onClick={() => openTrade(symbol)} className="min-w-0 flex-1 text-left">
                    <p className="text-[13px] font-medium text-ink-900">
                      {meta?.baseAsset ?? symbol.replace('USDT', '')}
                      <span className="ml-1 text-[11px] font-normal text-ink-400">/USDT</span>
                    </p>
                    <p className="text-[11px] text-ink-400">
                      {holding ? `${holding.quantity} held · ${fmtUsd(holding.marketValue ?? '0')}` : 'no position'}
                    </p>
                  </button>
                  <div className="text-right">
                    <p className="text-[13px] tabular-nums text-ink-900">{ticker ? fmtPrice(ticker.close, meta?.quotePrecision ?? 2) : '-'}</p>
                    <p className={`text-[11px] tabular-nums ${change === null ? 'text-ink-400' : change >= 0 ? 'text-pos' : 'text-neg'}`}>
                      {change === null ? 'no feed' : `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button type="button" onClick={() => openTrade(symbol)} className="btn-ghost px-2 py-1 text-[11.5px]">
                      Trade
                    </button>
                    <button
                      type="button"
                      onClick={() => void remove(symbol)}
                      aria-label={`Remove ${symbol}`}
                      className="rounded-md p-1 text-ink-300 hover:bg-ink-50 hover:text-ink-500"
                    >
                      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                        <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
                      </svg>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
