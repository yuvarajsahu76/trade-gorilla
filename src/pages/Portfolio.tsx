import { useEffect, useState } from 'react';
import type { TransactionDTO } from '../../shared/types';
import { api } from '../lib/api';
import { useAccount } from '../lib/store';
import { useMarket } from '../lib/marketContext';
import { fmtDateTime, fmtInr, fmtInrPrice, fmtPct, fmtQty, fmtSignedInr, toneTextOf } from '../lib/format';
import { Card, CardHeader, Chip, EmptyState, Metric, Skeleton } from '../components/ui';

const PALETTE = ['#0b0d10', '#0f9d58', '#2563eb', '#b45309', '#7c3aed', '#0891b2', '#be123c', '#4b5563', '#15803d', '#9333ea'];

function typeLabel(type: string): { label: string; tone: 'neutral' | 'pos' | 'neg' | 'warn' | 'dark' } {
  switch (type) {
    case 'TRADE_BUY':
      return { label: 'Buy', tone: 'pos' };
    case 'TRADE_SELL':
      return { label: 'Sell', tone: 'neg' };
    case 'FEE':
      return { label: 'Fee', tone: 'warn' };
    case 'RESET':
      return { label: 'Reset', tone: 'dark' };
    default:
      return { label: type, tone: 'neutral' };
  }
}

export function Portfolio() {
  const { snapshot } = useAccount();
  const { symbols } = useMarket();
  const [transactions, setTransactions] = useState<TransactionDTO[] | null>(null);
  const tz = snapshot?.tz ?? 'Asia/Kolkata';

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      api
        .transactions(200)
        .then((response) => {
          if (!cancelled) setTransactions(response.transactions);
        })
        .catch(() => {
          if (!cancelled) setTransactions([]);
        });
    void load();
    const timer = setInterval(load, 8000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  if (!snapshot) {
    return (
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <Skeleton key={index} className="h-[92px]" />
        ))}
      </div>
    );
  }

  const s = snapshot.summary;
  const holdings = snapshot.holdings;
  const equity = Number(s.equity) || 1;
  const cashShare = Math.max(0, Math.min(100, (Number(s.usdtTotal) / equity) * 100));
  const totalTone = Number(s.totalPnl) > 0 ? 'pos' : Number(s.totalPnl) < 0 ? 'neg' : 'flat';
  const todayTone = Number(s.todayPnl) > 0 ? 'pos' : Number(s.todayPnl) < 0 ? 'neg' : 'flat';

  return (
    <div className="space-y-3 sm:space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Metric label="Total equity" value={fmtInr(s.equity)} size="lg" />
        <Metric label="Invested" value={fmtInr(s.investedValue)} sub={`${holdings.length} coin${holdings.length === 1 ? '' : 's'}`} />
        <Metric label="Total P&L" value={fmtSignedInr(s.totalPnl)} tone={totalTone} sub={fmtPct(s.totalPnlPct)} />
        <Metric label="Today" value={fmtSignedInr(s.todayPnl)} tone={todayTone} sub={s.todayPct !== null ? fmtPct(s.todayPct) : 'since start'} />
      </div>

      <Card>
        <CardHeader title="Holdings" />
        {holdings.length === 0 ? (
          <EmptyState
            title="No coins yet"
            action={
              <button type="button" className="btn-primary" onClick={() => (window.location.hash = '#/trade')}>
                Buy your first coin
              </button>
            }
          />
        ) : (
          <div className="divide-y divide-ink-100">
            {holdings.map((holding) => {
              const meta = symbols.find((item) => item.symbol === holding.symbol);
              return (
                <div key={holding.asset} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-[14px] font-medium text-ink-900">
                      {holding.asset}
                      {Number(holding.lockedQuantity) > 0 ? <Chip>{fmtQty(holding.lockedQuantity, meta?.basePrecision ?? 8)} reserved</Chip> : null}
                    </p>
                    <p className="mt-0.5 truncate text-[11.5px] tabular-nums text-ink-400">
                      {fmtQty(holding.quantity, meta?.basePrecision ?? 8)} {holding.asset} · avg {fmtInrPrice(holding.avgCost, meta?.quotePrecision ?? 2)}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-[14px] font-medium tabular-nums text-ink-900">{fmtInr(holding.marketValue)}</p>
                    <p className={`text-[11.5px] tabular-nums ${toneTextOf(holding.unrealizedPnl)}`}>
                      {holding.unrealizedPnl ? fmtSignedInr(holding.unrealizedPnl) : '-'}
                      {holding.unrealizedPct !== null ? ` (${fmtPct(holding.unrealizedPct)})` : ''}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card>
        <CardHeader title="Split" />
        <div className="px-4 pb-4 sm:px-5">
          <div className="flex h-3 w-full overflow-hidden rounded-full bg-ink-100">
            <div className="h-full bg-ink-300" style={{ width: `${cashShare}%` }} title={`Cash ${cashShare.toFixed(1)}%`} />
            {holdings.map((holding, index) => (
              <div
                key={holding.asset}
                className="h-full"
                style={{ width: `${holding.allocationPct ?? 0}%`, backgroundColor: PALETTE[(index + 1) % PALETTE.length] }}
                title={`${holding.asset} ${(holding.allocationPct ?? 0).toFixed(1)}%`}
              />
            ))}
          </div>
          <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1">
            <span className="flex items-center gap-1.5 text-[11.5px] text-ink-600">
              <span className="h-2 w-2 rounded-sm bg-ink-300" /> Cash {cashShare.toFixed(0)}%
            </span>
            {holdings.map((holding, index) => (
              <span key={holding.asset} className="flex items-center gap-1.5 text-[11.5px] text-ink-600">
                <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: PALETTE[(index + 1) % PALETTE.length] }} />
                {holding.asset} {(holding.allocationPct ?? 0).toFixed(0)}%
              </span>
            ))}
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader title="Activity" />
        {transactions === null ? (
          <div className="space-y-1 px-4 pb-4">
            {Array.from({ length: 4 }).map((_, index) => (
              <Skeleton key={index} className="h-7" />
            ))}
          </div>
        ) : transactions.length === 0 ? (
          <EmptyState title="Nothing yet" />
        ) : (
          <div className="max-h-[440px] overflow-y-auto scroll-thin">
            <div className="divide-y divide-ink-100">
              {transactions.map((tx) => {
                const badge = typeLabel(tx.type);
                const isQuote = tx.asset === 'USDT';
                return (
                  <div key={tx.id} className="flex items-center justify-between gap-3 px-4 py-2.5 sm:px-5">
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 text-[13px] font-medium text-ink-900">
                        <Chip tone={badge.tone}>{badge.label}</Chip>
                        <span className="truncate text-[11.5px] font-normal text-ink-400">{fmtDateTime(tx.createdAt, tz)}</span>
                      </p>
                      {tx.note ? <p className="mt-0.5 truncate text-[11.5px] text-ink-400">{tx.note}</p> : null}
                    </div>
                    <div className="shrink-0 text-right">
                      <p className={`text-[13px] font-medium tabular-nums ${Number(tx.amount) > 0 ? 'text-pos' : Number(tx.amount) < 0 ? 'text-neg' : 'text-ink-500'}`}>
                        {isQuote ? `${Number(tx.amount) > 0 ? '+' : ''}${fmtInr(tx.amount)}` : `${Number(tx.amount) > 0 ? '+' : ''}${fmtQty(tx.amount, 8)} ${tx.asset}`}
                      </p>
                      <p className="text-[11px] tabular-nums text-ink-400">
                        {isQuote ? fmtInr(tx.balanceAfter) : `${fmtQty(tx.balanceAfter, 8)} ${tx.asset}`}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
