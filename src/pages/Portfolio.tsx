import { useEffect, useState } from 'react';
import type { TransactionDTO } from '../../shared/types';
import { api } from '../lib/api';
import { useAccount } from '../lib/store';
import { useMarket } from '../lib/marketContext';
import { fmtDateTime, fmtMoney, fmtPct, fmtPrice, fmtQty, fmtUsd, toneTextOf } from '../lib/format';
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
      <div className="grid gap-2 sm:grid-cols-3 xl:grid-cols-5">
        {Array.from({ length: 5 }).map((_, index) => (
          <Skeleton key={index} className="h-[70px]" />
        ))}
      </div>
    );
  }

  const s = snapshot.summary;
  const holdings = snapshot.holdings;
  const equity = Number(s.equity) || 1;
  const cashShare = Math.max(0, Math.min(100, (Number(s.usdtTotal) / equity) * 100));

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
        <Metric label="Total equity" value={fmtUsd(s.equity)} sub={`${fmtUsd(s.usdtTotal)} cash`} />
        <Metric label="Invested" value={fmtUsd(s.investedValue)} sub={`${holdings.length} positions`} />
        <Metric label="Unrealized P&L" value={fmtUsd(s.unrealizedPnl)} tone={Number(s.unrealizedPnl) > 0 ? 'pos' : Number(s.unrealizedPnl) < 0 ? 'neg' : 'flat'} sub="mark-to-market" />
        <Metric label="Realized P&L" value={fmtUsd(s.realizedPnl)} tone={Number(s.realizedPnl) > 0 ? 'pos' : Number(s.realizedPnl) < 0 ? 'neg' : 'flat'} sub="after fees" />
        <Metric label="Today's P&L" value={fmtUsd(s.todayPnl)} tone={Number(s.todayPnl) > 0 ? 'pos' : Number(s.todayPnl) < 0 ? 'neg' : 'flat'} sub={s.todayPct !== null ? fmtPct(s.todayPct) : 'since start'} />
      </div>

      <Card>
        <CardHeader title="Holdings" subtitle="Cost basis includes simulated fees" />
        {holdings.length === 0 ? (
          <EmptyState
            title="No open positions"
            detail="Buy a pair on the Trade screen; positions, average entry and P&L will show up here."
            action={
              <button type="button" className="btn-primary" onClick={() => (window.location.hash = '#/trade')}>
                Open trade screen
              </button>
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px]">
              <thead className="bg-ink-50/60">
                <tr>
                  <th className="th">Asset</th>
                  <th className="th text-right">Quantity</th>
                  <th className="th text-right">Avg entry</th>
                  <th className="th text-right">Mark</th>
                  <th className="th text-right">Value</th>
                  <th className="th text-right">Unrealized</th>
                  <th className="th text-right">Realized</th>
                  <th className="th text-right">Allocation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {holdings.map((holding) => {
                  const meta = symbols.find((item) => item.symbol === holding.symbol);
                  return (
                    <tr key={holding.asset} className="row-hover">
                      <td className="td">
                        <span className="font-medium text-ink-900">{holding.asset}</span>
                        <span className="ml-1 text-[11px] text-ink-400">/USDT</span>
                        {Number(holding.lockedQuantity) > 0 ? <Chip className="ml-1.5">{fmtQty(holding.lockedQuantity, meta?.basePrecision ?? 8)} reserved</Chip> : null}
                      </td>
                      <td className="td text-right">{fmtQty(holding.quantity, meta?.basePrecision ?? 8)}</td>
                      <td className="td text-right">{fmtPrice(holding.avgCost, meta?.quotePrecision ?? 2)}</td>
                      <td className={`td text-right ${holding.priceStale ? 'text-ink-400' : ''}`}>{holding.markPrice ? fmtPrice(holding.markPrice, meta?.quotePrecision ?? 2) : 'no feed'}</td>
                      <td className="td text-right font-medium">{fmtUsd(holding.marketValue)}</td>
                      <td className={`td text-right ${toneTextOf(holding.unrealizedPnl)}`}>
                        {holding.unrealizedPnl ? fmtUsd(holding.unrealizedPnl) : '-'}
                        {holding.unrealizedPct !== null ? <span className="ml-1 text-[11px] opacity-70">{fmtPct(holding.unrealizedPct)}</span> : null}
                      </td>
                      <td className={`td text-right ${toneTextOf(holding.realizedPnl)}`}>{fmtUsd(holding.realizedPnl)}</td>
                      <td className="td text-right text-ink-500">{holding.allocationPct !== null ? `${holding.allocationPct.toFixed(1)}%` : '-'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <CardHeader title="Allocation" subtitle="Share of total equity, including cash" />
        <div className="p-3 sm:p-4">
          <div className="flex h-3 w-full overflow-hidden rounded-full bg-ink-100">
            <div className="h-full bg-ink-300" style={{ width: `${cashShare}%` }} title={`USDT ${cashShare.toFixed(1)}%`} />
            {holdings.map((holding, index) => (
              <div
                key={holding.asset}
                className="h-full"
                style={{ width: `${holding.allocationPct ?? 0}%`, backgroundColor: PALETTE[(index + 1) % PALETTE.length] }}
                title={`${holding.asset} ${(holding.allocationPct ?? 0).toFixed(1)}%`}
              />
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
            <span className="flex items-center gap-1.5 text-[11.5px] text-ink-600">
              <span className="h-2 w-2 rounded-sm bg-ink-300" /> USDT {cashShare.toFixed(1)}%
            </span>
            {holdings.map((holding, index) => (
              <span key={holding.asset} className="flex items-center gap-1.5 text-[11.5px] text-ink-600">
                <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: PALETTE[(index + 1) % PALETTE.length] }} />
                {holding.asset} {(holding.allocationPct ?? 0).toFixed(1)}%
              </span>
            ))}
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader title="Transaction history" subtitle="Every balance movement in the simulated account" />
        {transactions === null ? (
          <div className="space-y-1 p-3">
            {Array.from({ length: 4 }).map((_, index) => (
              <Skeleton key={index} className="h-7" />
            ))}
          </div>
        ) : transactions.length === 0 ? (
          <EmptyState title="No transactions yet" detail="Your initial balance and every fill, fee and reset will be listed here." />
        ) : (
          <div className="max-h-[420px] overflow-auto scroll-thin">
            <table className="w-full min-w-[680px]">
              <thead className="sticky top-0 bg-white/95 backdrop-blur">
                <tr className="border-b border-ink-100">
                  <th className="th">Time</th>
                  <th className="th">Type</th>
                  <th className="th">Asset</th>
                  <th className="th text-right">Amount</th>
                  <th className="th text-right">Balance after</th>
                  <th className="th">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {transactions.map((tx) => {
                  const badge = typeLabel(tx.type);
                  return (
                    <tr key={tx.id} className="row-hover">
                      <td className="td text-ink-500">{fmtDateTime(tx.createdAt, tz)}</td>
                      <td className="td">
                        <Chip tone={badge.tone}>{badge.label}</Chip>
                      </td>
                      <td className="td font-medium">{tx.asset}</td>
                      <td className={`td text-right ${Number(tx.amount) > 0 ? 'text-pos' : Number(tx.amount) < 0 ? 'text-neg' : 'text-ink-500'}`}>
                        {Number(tx.amount) > 0 ? '+' : ''}
                        {fmtMoney(tx.amount, 8).replace(/\.?0+$/, '')}
                      </td>
                      <td className="td text-right text-ink-600">{fmtMoney(tx.balanceAfter, 4).replace(/\.?0+$/, '')}</td>
                      <td className="td max-w-[260px] truncate text-ink-500" title={tx.note ?? ''}>
                        {tx.note ?? '-'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
