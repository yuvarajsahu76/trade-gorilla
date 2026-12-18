import { useEffect, useState } from 'react';
import type { ExecutionDTO, OrderDTO } from '../../shared/types';
import { api } from '../lib/api';
import { useAccount } from '../lib/store';
import { useMarket } from '../lib/marketContext';
import { fmtDateTime, fmtInr, fmtInrPrice, fmtQty } from '../lib/format';
import { Card, CardHeader, Chip, EmptyState, Segmented, Skeleton } from '../components/ui';

const STATUS_TONE: Record<string, 'neutral' | 'pos' | 'neg' | 'warn' | 'dark'> = {
  FILLED: 'pos',
  PARTIALLY_FILLED: 'warn',
  NEW: 'neutral',
  CANCELED: 'neutral',
  EXPIRED: 'warn',
  REJECTED: 'neg',
};

export function History() {
  const { snapshot } = useAccount();
  const { symbols } = useMarket();
  const [tab, setTab] = useState<'orders' | 'fills'>('orders');
  const [orders, setOrders] = useState<OrderDTO[] | null>(null);
  const [fills, setFills] = useState<ExecutionDTO[] | null>(null);
  const tz = snapshot?.tz ?? 'Asia/Kolkata';

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      api
        .orders('all', 200)
        .then((response) => {
          if (!cancelled) setOrders(response.orders);
        })
        .catch(() => {
          if (!cancelled) setOrders([]);
        });
      api
        .executions(200)
        .then((response) => {
          if (!cancelled) setFills(response.executions);
        })
        .catch(() => {
          if (!cancelled) setFills([]);
        });
    };
    void load();
    const timer = setInterval(load, 8000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  const rows = tab === 'orders' ? orders : fills;
  const loading = rows === null;

  return (
    <div className="space-y-3 sm:space-y-4">
      <Card>
        <CardHeader
          title="History"
          action={
            <Segmented<'orders' | 'fills'>
              options={[
                { value: 'orders', label: 'Orders' },
                { value: 'fills', label: 'Fills' },
              ]}
              value={tab}
              onChange={setTab}
            />
          }
        />
        {loading ? (
          <div className="space-y-1 px-4 pb-4">
            {Array.from({ length: 5 }).map((_, index) => (
              <Skeleton key={index} className="h-9" />
            ))}
          </div>
        ) : (rows as unknown[]).length === 0 ? (
          <EmptyState title={tab === 'orders' ? 'No orders yet' : 'No fills yet'} />
        ) : (
          <div className="max-h-[calc(100vh-220px)] overflow-y-auto scroll-thin">
            <div className="divide-y divide-ink-100">
              {tab === 'orders'
                ? (orders ?? []).map((order) => {
                    const meta = symbols.find((item) => item.symbol === order.symbol);
                    return (
                      <div key={order.id} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
                        <div className="min-w-0">
                          <p className="flex items-center gap-1.5 text-[13.5px] font-medium text-ink-900">
                            {order.symbol.replace('USDT', '')}
                            <Chip tone={order.side === 'BUY' ? 'pos' : 'neg'}>{order.side === 'BUY' ? 'buy' : 'sell'}</Chip>
                            <span className="text-[11.5px] font-normal text-ink-400">{order.type === 'MARKET' ? 'market' : 'limit'}</span>
                          </p>
                          <p className="mt-0.5 truncate text-[11.5px] tabular-nums text-ink-400">
                            {fmtQty(order.quantity, meta?.basePrecision ?? 8)} {meta?.baseAsset ?? ''}
                            {order.avgFillPrice ? ` · filled at ${fmtInrPrice(order.avgFillPrice, meta?.quotePrecision ?? 2)}` : ''}
                            {order.price ? ` · limit ${fmtInrPrice(order.price, meta?.quotePrecision ?? 2)}` : ''}
                          </p>
                          <p className="text-[11px] text-ink-400">{fmtDateTime(order.createdAt, tz)}</p>
                        </div>
                        <div className="shrink-0 text-right">
                          <Chip tone={STATUS_TONE[order.status] ?? 'neutral'}>{order.status.replace('_', ' ').toLowerCase()}</Chip>
                          {Number(order.feePaid) > 0 ? <p className="mt-1 text-[11px] tabular-nums text-ink-400">fee {fmtInr(order.feePaid)}</p> : null}
                        </div>
                      </div>
                    );
                  })
                : (fills ?? []).map((fill) => {
                    const meta = symbols.find((item) => item.symbol === fill.symbol);
                    return (
                      <div key={fill.id} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
                        <div className="min-w-0">
                          <p className="flex items-center gap-1.5 text-[13.5px] font-medium text-ink-900">
                            {fill.symbol.replace('USDT', '')}
                            <Chip tone={fill.side === 'BUY' ? 'pos' : 'neg'}>{fill.side === 'BUY' ? 'buy' : 'sell'}</Chip>
                          </p>
                          <p className="mt-0.5 truncate text-[11.5px] tabular-nums text-ink-400">
                            {fmtQty(fill.quantity, meta?.basePrecision ?? 8)} {meta?.baseAsset ?? ''} at {fmtInrPrice(fill.price, meta?.quotePrecision ?? 2)}
                          </p>
                          <p className="text-[11px] text-ink-400">{fmtDateTime(fill.createdAt, tz)}</p>
                        </div>
                        <div className="shrink-0 text-right">
                          <p className="text-[13.5px] font-medium tabular-nums text-ink-900">{fmtInr(fill.quoteNotional)}</p>
                          <p className="text-[11px] tabular-nums text-ink-400">fee {fmtInr(fill.fee)}</p>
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
