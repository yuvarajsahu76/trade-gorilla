import type { AccountSnapshot } from '../../shared/types';
import { fmtDateTime, fmtPrice, fmtUsd, toneTextOf } from '../lib/format';
import { useAccount } from '../lib/store';
import { useMarket } from '../lib/marketContext';
import { Card, CardHeader, Chip, EmptyState, ErrorNote, Metric } from '../components/ui';
import { ConnectionNote } from '../components/StatusBadge';

/** Stablecoin-vs-stablecoin pairs are tradable but useless in a market overview. */
const STABLES = new Set(['USDCUSDT', 'FDUSDUSDT', 'TUSDUSDT', 'USDPUSDT', 'DAIUSDT', 'USD1USDT', 'RLUSDUSDT', 'BUSDUSDT', 'USDSUSDT', 'EURUSDT', 'AEURUSDT', 'XUSDUSDT']);

function MiniMarket({ limit = 7 }: { limit?: number }) {
  const { mini, symbols, setSymbol } = useMarket();
  // Built from the live ticker stream: the static build never downloads the full pair list.
  const rows = Object.values(mini)
    .filter((t) => t.symbol.endsWith('USDT') && !STABLES.has(t.symbol))
    .sort((a, b) => Number(b.quoteVolume) - Number(a.quoteVolume))
    .slice(0, limit);

  if (!rows.length) {
    return <EmptyState title="Market overview unavailable" detail="Waiting for the Binance market feed. Prices are never simulated." />;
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
            className="row-hover flex w-full items-center justify-between px-3 py-1.5 text-left sm:px-4"
          >
            <div className="min-w-0">
              <p className="text-[12.5px] font-medium text-ink-900">{meta?.baseAsset ?? ticker.symbol.replace('USDT', '')}</p>
              <p className="text-[10.5px] text-ink-400">USDT</p>
            </div>
            <div className="text-right">
              <p className="text-[12.5px] tabular-nums text-ink-900">{fmtPrice(ticker.close, meta?.quotePrecision ?? 2)}</p>
              <p className={`text-[10.5px] tabular-nums ${change >= 0 ? 'text-pos' : 'text-neg'}`}>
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
        detail="Add pairs from Markets to keep an eye on them here."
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
      {list.slice(0, 7).map((symbol) => {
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
            className="row-hover flex w-full items-center justify-between px-3 py-1.5 text-left sm:px-4"
          >
            <div>
              <p className="text-[12.5px] font-medium text-ink-900">{meta?.baseAsset ?? symbol.replace('USDT', '')}</p>
              <p className="text-[10.5px] text-ink-400">USDT</p>
            </div>
            <div className="text-right">
              <p className="text-[12.5px] tabular-nums text-ink-900">{price ? fmtPrice(price, meta?.quotePrecision ?? 2) : '-'}</p>
              <p className={`text-[10.5px] tabular-nums ${change === null ? 'text-ink-400' : change >= 0 ? 'text-pos' : 'text-neg'}`}>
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

  if (!snapshot) {
    return (
      <div className="space-y-3">
        {error ? <ErrorNote onRetry={() => void refresh()}>{error}</ErrorNote> : null}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="card h-[70px] animate-pulse bg-ink-50" />
          ))}
        </div>
      </div>
    );
  }

  const s = snapshot.summary;
  const timezone = snapshot.tz ?? 'Asia/Kolkata';
  const todayTone = Number(s.todayPnl) > 0 ? 'pos' : Number(s.todayPnl) < 0 ? 'neg' : 'flat';
  const unrealTone = Number(s.unrealizedPnl) > 0 ? 'pos' : Number(s.unrealizedPnl) < 0 ? 'neg' : 'flat';
  const realTone = Number(s.realizedPnl) > 0 ? 'pos' : Number(s.realizedPnl) < 0 ? 'neg' : 'flat';
  const totalTone = Number(s.totalPnl) > 0 ? 'pos' : Number(s.totalPnl) < 0 ? 'neg' : 'flat';

  return (
    <div className="space-y-3">
      <ConnectionNote />

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
        <Metric
          label="Total equity"
          value={fmtUsd(s.equity)}
          sub={
            <span className={toneTextOf(s.totalPnl)}>
              {Number(s.totalPnl) >= 0 ? '+' : ''}
              {s.totalPnlPct?.toFixed(2) ?? '0.00'}% all time
            </span>
          }
          tone={totalTone}
        />
        <Metric label="Available USDT" value={fmtUsd(s.usdtFree)} sub={`${fmtUsd(s.usdtLocked)} reserved`} />
        <Metric label="Invested value" value={fmtUsd(s.investedValue)} sub={`${snapshot.holdings.length} position${snapshot.holdings.length === 1 ? '' : 's'}`} />
        <Metric label="Today's P&L" value={fmtUsd(s.todayPnl)} sub={s.todayPct !== null ? `${s.todayPct >= 0 ? '+' : ''}${s.todayPct.toFixed(2)}% today` : 'since start'} tone={todayTone} />
        <Metric label="Unrealized P&L" value={fmtUsd(s.unrealizedPnl)} sub="open positions" tone={unrealTone} />
        <Metric label="Realized P&L" value={fmtUsd(s.realizedPnl)} sub="closed trades, net of fees" tone={realTone} />
      </div>

      {s.unpricedSymbols.length ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-[11.5px] leading-snug text-amber-800">
          No mark price for {s.unpricedSymbols.join(', ')} right now, so {s.unpricedSymbols.length === 1 ? 'it is' : 'they are'} valued at cost basis.
        </p>
      ) : null}

      <div className="grid gap-3 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="Market overview"
            subtitle="Top USDT pairs by 24h volume"
            action={
              <button type="button" className="text-[11.5px] font-medium text-ink-600 underline underline-offset-2" onClick={() => (window.location.hash = '#/markets')}>
                All markets
              </button>
            }
          />
          <MiniMarket />
        </Card>

        <Card>
          <CardHeader
            title="Watchlist"
            subtitle={`${snapshot.watchlist.length} pairs`}
            action={
              <button type="button" className="text-[11.5px] font-medium text-ink-600 underline underline-offset-2" onClick={() => (window.location.hash = '#/watchlist')}>
                Manage
              </button>
            }
          />
          <WatchlistCard snapshot={snapshot} />
        </Card>
      </div>

      <Card>
        <CardHeader
          title="Recent executions"
          subtitle="Every simulated fill, newest first"
          action={
            <button type="button" className="text-[11.5px] font-medium text-ink-600 underline underline-offset-2" onClick={() => (window.location.hash = '#/history')}>
              Full history
            </button>
          }
        />
        {snapshot.recentExecutions.length === 0 ? (
          <EmptyState
            title="No fills yet"
            detail="Place your first simulated order from the Trade screen. It fills against real Binance order-book depth."
            action={
              <button type="button" className="btn-primary" onClick={() => (window.location.hash = '#/trade')}>
                Open trade screen
              </button>
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px]">
              <thead className="bg-ink-50/60">
                <tr>
                  <th className="th">Pair</th>
                  <th className="th">Side</th>
                  <th className="th text-right">Price</th>
                  <th className="th text-right">Quantity</th>
                  <th className="th text-right">Value</th>
                  <th className="th text-right">Fee</th>
                  <th className="th text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {snapshot.recentExecutions.slice(0, 8).map((fill) => {
                  const meta = symbols.find((item) => item.symbol === fill.symbol);
                  return (
                    <tr key={fill.id} className="row-hover">
                      <td className="td font-medium">{fill.symbol}</td>
                      <td className="td">
                        <Chip tone={fill.side === 'BUY' ? 'pos' : 'neg'}>{fill.side === 'BUY' ? 'Buy' : 'Sell'}</Chip>
                      </td>
                      <td className="td text-right">{fmtPrice(fill.price, meta?.quotePrecision ?? 2)}</td>
                      <td className="td text-right">{fill.quantity}</td>
                      <td className="td text-right">{fmtUsd(fill.quoteNotional)}</td>
                      <td className="td text-right text-ink-500">{fmtUsd(fill.fee)}</td>
                      <td className="td text-right text-ink-500">{fmtDateTime(fill.createdAt, timezone)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <p className="text-[11px] leading-snug text-ink-400">
        Paper trading only: virtual balance, simulated fills, no real orders. Mark prices refresh about every 5 seconds from Binance; the trade screen
        uses the live stream. Day boundary uses {timezone}
        {snapshot.account.dayStartDate ? `, current session started ${snapshot.account.dayStartDate}` : ''}.
      </p>
    </div>
  );
}
