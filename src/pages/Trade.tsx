import { useEffect, useMemo, useState } from 'react';
import type { Timeframe } from '../../shared/types';
import { useMarket } from '../lib/marketContext';
import { api } from '../lib/api';
import { useAccount } from '../lib/store';
import { fmtInrCompact, fmtInrPrice, fmtPct, fmtQty, timeAgo } from '../lib/format';
import { PriceChart } from '../components/Chart';
import { OrderPanel } from '../components/OrderPanel';
import { OrderBook } from '../components/OrderBook';
import { TradesFeed } from '../components/TradesFeed';
import { ConnectionNote, StatusBadge } from '../components/StatusBadge';
import { Card, CardHeader, Chip, EmptyState, Modal, Segmented } from '../components/ui';

const TIMEFRAMES: { value: Timeframe; label: string }[] = [
  { value: '1m', label: '1m' },
  { value: '5m', label: '5m' },
  { value: '15m', label: '15m' },
  { value: '1h', label: '1h' },
  { value: '4h', label: '4h' },
  { value: '1d', label: '1d' },
];

function PairPicker({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { symbols, mini, symbol, setSymbol } = useMarket();
  const [query, setQuery] = useState('');
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const metaBySymbol = new Map(symbols.map((s) => [s.symbol, s]));
    const all = Object.values(mini).filter((t) => t.symbol.endsWith('USDT'));
    const list = all.length ? all : symbols.map((s) => ({ symbol: s.symbol, close: null, priceChangePercent: null, quoteVolume: '0' }));
    const filtered = q ? list.filter((t) => t.symbol.toLowerCase().includes(q)) : list;
    return [...filtered].sort((a, b) => Number(b.quoteVolume ?? 0) - Number(a.quoteVolume ?? 0)).slice(0, 60).map((t) => ({
      symbol: t.symbol,
      base: metaBySymbol.get(t.symbol)?.baseAsset ?? t.symbol.replace('USDT', ''),
      precision: metaBySymbol.get(t.symbol)?.quotePrecision ?? 2,
      price: t.close ?? null,
      change: t.priceChangePercent === null || t.priceChangePercent === undefined ? null : Number(t.priceChangePercent),
    }));
  }, [symbols, mini, query]);

  return (
    <Modal open={open} onClose={onClose} title="Choose a coin">
      <input
        autoFocus
        className="field mb-2"
        placeholder="Search BTC, ETH, SOL…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        aria-label="Search pairs"
      />
      <div className="max-h-[50vh] overflow-y-auto scroll-thin">
        {rows.map((row) => (
          <button
            key={row.symbol}
            type="button"
            onClick={() => {
              setSymbol(row.symbol);
              onClose();
            }}
            className={`flex w-full items-center justify-between rounded-lg px-2 py-2.5 text-left hover:bg-ink-50 ${symbol === row.symbol ? 'bg-ink-100' : ''}`}
          >
            <span className="text-[13.5px] font-medium text-ink-900">
              {row.base}
              <span className="text-[11px] font-normal text-ink-400"> / USDT</span>
            </span>
            <span className="flex items-center gap-2 text-[12.5px] tabular-nums">
              <span className="text-ink-700">{row.price ? fmtInrPrice(row.price, row.precision) : '-'}</span>
              <span className={row.change !== null && row.change >= 0 ? 'text-pos' : 'text-neg'}>{row.change !== null ? `${row.change >= 0 ? '+' : ''}${row.change.toFixed(2)}%` : ''}</span>
            </span>
          </button>
        ))}
        {!rows.length ? <p className="px-2 py-6 text-center text-[12px] text-ink-400">No coin matched.</p> : null}
      </div>
    </Modal>
  );
}

export function Trade() {
  const { symbol, meta, ticker, mini, book, trades, timeframe, setTimeframe, kline } = useMarket();
  const { snapshot, cancelOrder, refresh } = useAccount();
  const [pickerOpen, setPickerOpen] = useState(false);

  // Static build: the full exchangeInfo list is not downloaded, so load this pair's filters on demand.
  useEffect(() => {
    if (meta) return;
    let cancelled = false;
    void api.ensureSymbol(symbol).then(() => {
      if (!cancelled) void refresh(true);
    });
    return () => {
      cancelled = true;
    };
  }, [meta, symbol, refresh]);

  const live = ticker ?? (mini[symbol] ? { lastPrice: mini[symbol].close, priceChangePercent: mini[symbol].priceChangePercent, high: mini[symbol].high, low: mini[symbol].low, quoteVolume: mini[symbol].quoteVolume, volume: mini[symbol].volume, priceChange: '0', symbol, eventTime: mini[symbol].eventTime } : null);
  const change = live ? Number(live.priceChangePercent) : null;
  const precision = meta?.quotePrecision ?? 2;
  const openOrders = snapshot?.openOrders.filter((order) => order.symbol === symbol) ?? [];

  return (
    <div className="space-y-3 sm:space-y-4">
      <ConnectionNote />

      <Card>
        <div className="flex flex-wrap items-end justify-between gap-3 px-4 py-3.5 sm:px-5">
          <button type="button" onClick={() => setPickerOpen(true)} className="flex items-center gap-1.5 rounded-lg py-0.5 hover:opacity-70">
            <span className="text-[17px] font-semibold text-ink-900">
              {meta?.baseAsset ?? symbol.replace('USDT', '')}
              <span className="text-[12px] font-normal text-ink-400"> / USDT</span>
            </span>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="#8b95a1" strokeWidth="1.6">
              <path d="M4 6.5L8 10.5l4-4" />
            </svg>
          </button>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <div className="flex items-baseline gap-2">
              <span className="text-[22px] font-semibold tabular-nums tracking-[-0.02em] text-ink-900 sm:text-[26px]">{live ? fmtInrPrice(live.lastPrice, precision) : '-'}</span>
              <span className={`text-[13px] font-medium tabular-nums ${change === null ? 'text-ink-400' : change >= 0 ? 'text-pos' : 'text-neg'}`}>{fmtPct(change)}</span>
            </div>
            <span className="hidden sm:inline-flex">
              <StatusBadge />
            </span>
          </div>
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-1 border-t border-ink-100 px-4 py-2 text-[12px] text-ink-500 sm:px-5">
          <span>
            High <span className="tabular-nums text-ink-800">{live ? fmtInrPrice(live.high, precision) : '-'}</span>
          </span>
          <span>
            Low <span className="tabular-nums text-ink-800">{live ? fmtInrPrice(live.low, precision) : '-'}</span>
          </span>
          <span>
            24h vol <span className="tabular-nums text-ink-800">{live ? fmtInrCompact(live.quoteVolume) : '-'}</span>
          </span>
        </div>
      </Card>

      <div className="grid gap-3 sm:gap-4 lg:grid-cols-[minmax(0,1fr)_330px]">
        <div className="order-1 space-y-3 lg:col-start-1 lg:row-start-1">
          <Card>
            <div className="px-3 py-2">
              <Segmented<Timeframe> options={TIMEFRAMES} value={timeframe} onChange={setTimeframe} />
            </div>
            <PriceChart symbol={symbol} timeframe={timeframe} meta={meta} kline={kline} height={320} />
          </Card>
        </div>

        <div className="order-2 space-y-3 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <OrderPanel />

          <Card>
            <CardHeader title="Open orders" subtitle={openOrders.length ? `${openOrders.length} working` : 'none'} />
            {openOrders.length === 0 ? (
              <p className="px-4 py-5 text-center text-[12px] text-ink-400">No working orders.</p>
            ) : (
              <div className="divide-y divide-ink-100">
                {openOrders.map((order) => {
                  const filled = Number(order.filledQuantity) / Number(order.quantity || '1');
                  return (
                    <div key={order.id} className="px-4 py-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-[12.5px]">
                          <Chip tone={order.side === 'BUY' ? 'pos' : 'neg'}>{order.side}</Chip>
                          <span className="tabular-nums text-ink-800">{fmtInrPrice(order.price ?? '0', precision)}</span>
                        </span>
                        <button type="button" onClick={() => void cancelOrder(order.id)} className="text-[12px] font-medium text-neg underline underline-offset-2">
                          Cancel
                        </button>
                      </div>
                      <p className="mt-1 text-[11.5px] tabular-nums text-ink-500">
                        {fmtQty(order.filledQuantity, meta?.basePrecision ?? 8)} / {fmtQty(order.quantity, meta?.basePrecision ?? 8)} {meta?.baseAsset} · {timeAgo(order.createdAt)}
                      </p>
                      <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-ink-100">
                        <div className="h-full bg-ink-900" style={{ width: `${Math.min(100, filled * 100)}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>

        <div className="order-3 grid gap-3 sm:grid-cols-2 lg:col-start-1 lg:row-start-2">
          <Card>
            <CardHeader title="Order book" />
            <OrderBook book={book} precision={precision} />
          </Card>
          <Card>
            <CardHeader title="Recent trades" />
            <TradesFeed trades={trades} precision={precision} tz={snapshot?.tz ?? 'Asia/Kolkata'} />
          </Card>
        </div>
      </div>

      {!snapshot?.symbols.length ? <EmptyState title="Coins unavailable" detail="Binance pair data could not be reached." /> : null}

      <PairPicker open={pickerOpen} onClose={() => setPickerOpen(false)} />
    </div>
  );
}
