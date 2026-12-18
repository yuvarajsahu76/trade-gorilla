import type { AccountSnapshot } from '../../shared/types';
import { fmtDateTime, fmtInr, fmtInrPrice, fmtPct, fmtQty, fmtSignedInr, toneTextOf } from '../lib/format';
import { useAccount } from '../lib/store';
import { useMarket } from '../lib/marketContext';
import { useFx } from '../lib/fx';
import { Card, CardHeader, Chip, EmptyState, ErrorNote, Metric } from '../components/ui';
import { ConnectionNote } from '../components/StatusBadge';

/** Stablecoin-vs-stablecoin pairs are tradable but useless in a market overview. */
const STABLES = new Set(['USDCUSDT', 'FDUSDUSDT', 'TUSDUSDT', 'USDPUSDT', 'DAIUSDT', 'USD1USDT', 'RLUSDUSDT', 'BUSDUSDT', 'USDSUSDT', 'EURUSDT', 'AEURUSDT', 'XUSDUSDT']);

function MiniMarket({ limit = 6 }: { limit?: number }) {
  const { mini, symbols, setSymbol } = useMarket();
  // Built from the live ticker stream: the static build never downloads the full pair list.
  const rows = Object.values(mini)
    .filter((t) => t.symbol.endsWith('USDT') && !STABLES.has(t.symbol))
    .sort((a, b) => Number(b.quoteVolume) - Number(a.quoteVolume))
    .slice(0, limit);

  if (!rows.length) {
    return <EmptyState title="Market overview unavailable" detail="Waiting for the Binance market feed." />;
  }

  return (
    <div className="divide-y divide-ink-100">
      {rows.map((ticker) => {
        const change = Number(ticker.priceChangePercent);
        const meta = symbols.find((s) => s.symbol === ticker.symbol);
        return (
          <button
            key={ticker.symbol}
            type="button"
            onClick={() => {
              setSymbol(ticker.symbol);
              window.location.hash = '#/trade';
            }}
            className="row-hover flex w-full items-center justify-between px-4 py-2.5 text-left sm:px-5"
          >
            <div className="min-w-0">
              <p className="text-[14px] font-medium text-ink-900">{meta?.baseAsset ?? ticker.symbol.replace('USDT', '')}</p>
            </div>
            <div className="text-right">
              <p className="text-[14px] tabular-nums text-ink-900">{fmtInrPrice(ticker.close, meta?.quotePrecision ?? 2)}</p>
              <p className={`text-[11.5px] tabular-nums ${change >= 0 ? 'text-pos' : 'text-neg'}`}>
                {change >= 0 ? '+' : ''}
                {change.toFixed(2)}%
              </p>
            </div>
          </button>
        );
      })}
    </div>
  );
}

function WatchlistCard({ snapshot }: { snapshot: AccountSnapshot }) {
  const { mini, symbols, setSymbol } = useMarket();
  const list = snapshot.watchlist;
  if (!list.length) {
    return (
      <EmptyState
        title="No pairs in your watchlist"
        action={
          <button type="button" className="btn-ghost" onClick={() => (window.location.hash = '#/markets')}>
            Browse markets
          </button>
        }
      />
    );
  }
  return (
    <div className="divide-y divide-ink-100">
      {list.slice(0, 6).map((symbol) => {
        const ticker = mini[symbol];
        const meta = symbols.find((s) => s.symbol === symbol);
        const price = ticker?.close ?? snapshot.prices[symbol] ?? null;
        const change = ticker ? Number(ticker.priceChangePercent) : null;
        return (
          <button
            key={symbol}
            type="button"
            onClick={() => {
              setSymbol(symbol);
              window.location.hash = '#/trade';
            }}
            className="row-hover flex w-full items-center justify-between px-4 py-2.5 text-left sm:px-5"
          >
            <div>
              <p className="text-[14px] font-medium text-ink-900">{meta?.baseAsset ?? symbol.replace('USDT', '')}</p>
            </div>
            <div className="text-right">
              <p className="text-[14px] tabular-nums text-ink-900">{price ? fmtInrPrice(price, meta?.quotePrecision ?? 2) : '-'}</p>
              <p className={`text-[11.5px] tabular-nums ${change === null ? 'text-ink-400' : change >= 0 ? 'text-pos' : 'text-neg'}`}>
                {change === null ? 'no feed' : `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`}
              </p>
            </div>
          </button>
        );
      })}
    </div>
  );
}

export function Dashboard() {
  const { snapshot, error, refresh } = useAccount();
  const { symbols } = useMarket();
  const fx = useFx();

  if (!snapshot) {
    return (
      <div className="space-y-3">
        {error ? <ErrorNote onRetry={() => void refresh()}>{error}</ErrorNote> : null}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {Array.from({ length: 3 }).map((_, index) => (
            <div key={index} className="card h-[92px] animate-pulse bg-ink-50" />
          ))}
        </div>
      </div>
    );
  }

  const s = snapshot.summary;
  const timezone = snapshot.tz ?? 'Asia/Kolkata';
  const todayTone = Number(s.todayPnl) > 0 ? 'pos' : Number(s.todayPnl) < 0 ? 'neg' : 'flat';

  return (
    <div className="space-y-3 sm:space-y-4">
      <ConnectionNote />

      <div className="card px-4 py-5 sm:px-6 sm:py-6">
        <p className="label">Total equity</p>
        <p className="mt-2 text-[32px] font-semibold leading-none tabular-nums tracking-[-0.03em] text-ink-900 sm:text-[40px]">{fmtInr(s.equity)}</p>
        <div className={`mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-medium ${toneTextOf(s.totalPnl)}`}>
          <span className="tabular-nums">{fmtSignedInr(s.totalPnl)}</span>
          <span className="tabular-nums opacity-80">{fmtPct(s.totalPnlPct)}</span>
          <span className="text-[11.5px] font-normal text-ink-400">all time</span>
        </div>
        {fx.stale ? <p className="mt-2 text-[11px] text-amber-700">Rupee rate is a saved one from {fx.asOf ? fmtDateTime(fx.asOf, timezone) : 'earlier'}.</p> : null}
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Metric label="Available" value={fmtInr(s.usdtFree)} sub={Number(s.usdtLocked) > 0 ? `${fmtInr(s.usdtLocked)} reserved` : undefined} />
        <Metric label="Invested" value={fmtInr(s.investedValue)} sub={`${snapshot.holdings.length} coin${snapshot.holdings.length === 1 ? '' : 's'}`} />
        <Metric
          label="Today"
          value={fmtSignedInr(s.todayPnl)}
          tone={todayTone}
          sub={s.todayPct !== null ? fmtPct(s.todayPct) : 'since start'}
          className="col-span-2 sm:col-span-1"
        />
      </div>

      {s.unpricedSymbols.length ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-[11.5px] leading-snug text-amber-800">
          No price for {s.unpricedSymbols.join(', ')} right now, so {s.unpricedSymbols.length === 1 ? 'it is' : 'they are'} valued at cost.
        </p>
      ) : null}

      <div className="grid gap-3 sm:gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="Markets"
            action={
              <button type="button" className="text-[12px] font-medium text-ink-600 underline underline-offset-2" onClick={() => (window.location.hash = '#/markets')}>
                See all
              </button>
            }
          />
          <MiniMarket />
        </Card>

        <Card>
          <CardHeader
            title="Watchlist"
            action={
              <button type="button" className="text-[12px] font-medium text-ink-600 underline underline-offset-2" onClick={() => (window.location.hash = '#/watchlist')}>
                Manage
              </button>
            }
          />
          <WatchlistCard snapshot={snapshot} />
        </Card>
      </div>

      <Card>
        <CardHeader
          title="Recent trades"
          action={
            <button type="button" className="text-[12px] font-medium text-ink-600 underline underline-offset-2" onClick={() => (window.location.hash = '#/history')}>
              History
            </button>
          }
        />
        {snapshot.recentExecutions.length === 0 ? (
          <EmptyState
            title="No trades yet"
            action={
              <button type="button" className="btn-primary" onClick={() => (window.location.hash = '#/trade')}>
                Make your first trade
              </button>
            }
          />
        ) : (
          <div className="divide-y divide-ink-100">
            {snapshot.recentExecutions.slice(0, 6).map((fill) => {
              const meta = symbols.find((item) => item.symbol === fill.symbol);
              return (
                <div key={fill.id} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-[14px] font-medium text-ink-900">
                      {meta?.baseAsset ?? fill.symbol.replace('USDT', '')}
                      <Chip tone={fill.side === 'BUY' ? 'pos' : 'neg'}>{fill.side === 'BUY' ? 'buy' : 'sell'}</Chip>
                    </p>
                    <p className="mt-0.5 truncate text-[11.5px] tabular-nums text-ink-400">
                      {fmtQty(fill.quantity, meta?.basePrecision ?? 8)} {meta?.baseAsset ?? ''} · {fmtDateTime(fill.createdAt, timezone)}
                    </p>
                  </div>
                  <p className="shrink-0 text-[14px] font-medium tabular-nums text-ink-900">{fmtInr(fill.quoteNotional)}</p>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <p className="px-1 text-[11px] leading-snug text-ink-400 sm:hidden">Paper trading only. Virtual funds, no real orders.</p>
    </div>
  );
}
