import { useMemo, useState } from 'react';
import { useMarket } from '../lib/marketContext';
import { useAccount } from '../lib/store';
import { fmtPrice } from '../lib/format';
import { Card, CardHeader, EmptyState } from '../components/ui';
import { ConnectionNote } from '../components/StatusBadge';

type SortKey = 'volume' | 'change' | 'price' | 'symbol';

export function Markets() {
  const { symbols, mini, setSymbol } = useMarket();
  const { snapshot, addWatch, removeWatch } = useAccount();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortKey>('volume');
  const watchlist = new Set(snapshot?.watchlist ?? []);

  const rows = useMemo(() => {
    const metaBySymbol = new Map(symbols.map((s) => [s.symbol, s]));
    const source = Object.values(mini).filter((t) => t.symbol.endsWith('USDT'));
    const list = (source.length ? source : symbols.map((s) => ({ symbol: s.symbol, close: null, priceChangePercent: null, high: null, low: null, quoteVolume: '0' }))).map(
      (ticker) => {
        const meta = metaBySymbol.get(ticker.symbol);
        return {
          symbol: ticker.symbol,
          base: meta?.baseAsset ?? ticker.symbol.replace('USDT', ''),
          precision: meta?.quotePrecision ?? 2,
          price: ticker.close ?? null,
          change: ticker.priceChangePercent === null || ticker.priceChangePercent === undefined ? null : Number(ticker.priceChangePercent),
          high: ticker.high ?? null,
          low: ticker.low ?? null,
          volume: Number(ticker.quoteVolume ?? 0),
        };
      },
    );
    const filtered = query.trim()
      ? list.filter((row) => row.symbol.toLowerCase().includes(query.trim().toLowerCase()))
      : list;
    filtered.sort((a, b) => {
      switch (sort) {
        case 'change':
          return (b.change ?? -Infinity) - (a.change ?? -Infinity);
        case 'price':
          return Number(b.price ?? 0) - Number(a.price ?? 0);
        case 'symbol':
          return a.symbol.localeCompare(b.symbol);
        default:
          return b.volume - a.volume;
      }
    });
    return filtered;
  }, [symbols, mini, query, sort]);

  const openTrade = (symbol: string) => {
    setSymbol(symbol);
    window.location.hash = '#/trade';
  };

  return (
    <div className="space-y-3">
      <ConnectionNote />
      <Card>
        <CardHeader
          title="Markets"
          subtitle={`${rows.length} USDT spot pairs from Binance public market data`}
          action={
            <div className="flex items-center gap-2">
              <input
                className="field h-8 w-36 py-1 text-[12px] sm:w-52"
                placeholder="Search pair…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label="Search trading pairs"
              />
              <select className="field h-8 w-auto py-1 text-[12px]" value={sort} onChange={(event) => setSort(event.target.value as SortKey)} aria-label="Sort pairs">
                <option value="volume">Volume</option>
                <option value="change">24h change</option>
                <option value="price">Price</option>
                <option value="symbol">A-Z</option>
              </select>
            </div>
          }
        />
        {!rows.length ? (
          <EmptyState title="No pairs loaded" detail="The trading-pair list comes from Binance exchangeInfo. It will appear as soon as the server can reach Binance." />
        ) : rows.length === 0 ? (
          <EmptyState title="No matches" detail={`Nothing matched "${query}".`} />
        ) : (
          <div className="max-h-[calc(100vh-230px)] overflow-auto scroll-thin">
            <table className="w-full min-w-[620px]">
              <thead className="sticky top-0 z-10 bg-white/95 backdrop-blur">
                <tr className="border-b border-ink-100">
                  <th className="th">Pair</th>
                  <th className="th text-right">Price</th>
                  <th className="th text-right">24h change</th>
                  <th className="th hidden text-right sm:table-cell">24h high</th>
                  <th className="th hidden text-right sm:table-cell">24h low</th>
                  <th className="th text-right">24h volume</th>
                  <th className="th text-right"> </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {rows.map((row) => (
                  <tr key={row.symbol} className="row-hover cursor-pointer" onClick={() => openTrade(row.symbol)}>
                    <td className="td">
                      <div className="flex items-center gap-1.5">
                        <span className="font-medium text-ink-900">{row.base}</span>
                        <span className="text-[11px] text-ink-400">/USDT</span>
                      </div>
                    </td>
                    <td className="td text-right text-ink-900">{row.price ? fmtPrice(row.price, row.precision) : <span className="text-ink-300">no feed</span>}</td>
                    <td className={`td text-right ${row.change === null ? 'text-ink-300' : row.change >= 0 ? 'text-pos' : 'text-neg'}`}>
                      {row.change === null ? '-' : `${row.change >= 0 ? '+' : ''}${row.change.toFixed(2)}%`}
                    </td>
                    <td className="td hidden text-right text-ink-600 sm:table-cell">{row.high ? fmtPrice(row.high, row.precision) : '-'}</td>
                    <td className="td hidden text-right text-ink-600 sm:table-cell">{row.low ? fmtPrice(row.low, row.precision) : '-'}</td>
                    <td className="td text-right text-ink-600">{row.volume ? `$${(row.volume / 1_000_000).toFixed(2)}M` : '-'}</td>
                    <td className="td text-right">
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          if (watchlist.has(row.symbol)) void removeWatch(row.symbol);
                          else void addWatch(row.symbol);
                        }}
                        aria-label={watchlist.has(row.symbol) ? `Remove ${row.symbol} from watchlist` : `Add ${row.symbol} to watchlist`}
                        className={`rounded-md px-1.5 py-1 text-[13px] leading-none ${watchlist.has(row.symbol) ? 'text-amber-500' : 'text-ink-300 hover:text-ink-500'}`}
                      >
                        {watchlist.has(row.symbol) ? '★' : '☆'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="text-[11px] text-ink-400">
        Prices and 24h statistics stream from Binance public market data. A dash means no data has arrived yet; nothing is filled in with an estimate.
      </p>
    </div>
  );
}
