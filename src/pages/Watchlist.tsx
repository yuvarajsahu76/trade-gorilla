import { useMemo, useState } from 'react';
import { useAccount } from '../lib/store';
import { useMarket } from '../lib/marketContext';
import { fmtInr, fmtInrPrice, fmtQty } from '../lib/format';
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
      toast.push('success', `${symbol} added`);
    } catch {
      toast.push('error', 'Could not add');
    }
  };

  const remove = async (symbol: string) => {
    try {
      await removeWatch(symbol);
      toast.push('info', `${symbol} removed`);
    } catch {
      toast.push('error', 'Could not remove');
    }
  };

  return (
    <div className="space-y-3 sm:space-y-4">
      <Card>
        <CardHeader title="Watchlist" />
        <div className="px-4 pb-3 sm:px-5">
          <div className="relative">
            <input
              className="field"
              placeholder="Add a coin — BTC, ETH, SOL…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="Search pairs to add"
            />
            {suggestions.length ? (
              <div className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-xl border border-ink-200 bg-white shadow-lg">
                {suggestions.map((meta) => (
                  <button
                    key={meta.symbol}
                    type="button"
                    onClick={() => void add(meta.symbol)}
                    className="flex w-full items-center justify-between px-3 py-2.5 text-left text-[13px] hover:bg-ink-50"
                  >
                    <span className="font-medium text-ink-900">
                      {meta.baseAsset}
                      <span className="ml-1 text-[11px] font-normal text-ink-400">USDT</span>
                    </span>
                    <span className="tabular-nums text-ink-500">{mini[meta.symbol] ? fmtInrPrice(mini[meta.symbol].close, meta.quotePrecision) : 'add +'}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </div>

        {watched.length === 0 ? (
          <EmptyState title="Nothing watched yet" detail="Search above to add a coin." />
        ) : (
          <div className="divide-y divide-ink-100">
            {watched.map((symbol) => {
              const meta = symbols.find((s) => s.symbol === symbol);
              const ticker = mini[symbol];
              const change = ticker ? Number(ticker.priceChangePercent) : null;
              const holding = snapshot?.holdings.find((h) => h.symbol === symbol);
              return (
                <div key={symbol} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
                  <button type="button" onClick={() => openTrade(symbol)} className="min-w-0 flex-1 text-left">
                    <p className="text-[14px] font-medium text-ink-900">
                      {meta?.baseAsset ?? symbol.replace('USDT', '')}
                      <span className="ml-1 text-[11px] font-normal text-ink-400">USDT</span>
                    </p>
                    <p className="mt-0.5 truncate text-[11.5px] text-ink-400">
                      {holding ? `${fmtQty(holding.quantity, meta?.basePrecision ?? 8)} held · ${fmtInr(holding.marketValue ?? '0')}` : 'not held'}
                    </p>
                  </button>
                  <div className="shrink-0 text-right">
                    <p className="text-[14px] tabular-nums text-ink-900">{ticker ? fmtInrPrice(ticker.close, meta?.quotePrecision ?? 2) : '-'}</p>
                    <p className={`text-[11.5px] tabular-nums ${change === null ? 'text-ink-400' : change >= 0 ? 'text-pos' : 'text-neg'}`}>
                      {change === null ? 'no feed' : `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void remove(symbol)}
                    aria-label={`Remove ${symbol}`}
                    className="shrink-0 rounded-md p-1.5 text-ink-300 hover:bg-ink-50 hover:text-ink-500"
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
                    </svg>
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
