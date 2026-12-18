import { useEffect, useState } from 'react';
import type { ExecutionDTO, OrderDTO } from '../../shared/types';
import { api } from '../lib/api';
import { useAccount } from '../lib/store';
import { useMarket } from '../lib/marketContext';
import { fmtDateTime, fmtPrice, fmtQty, fmtUsd } from '../lib/format';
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

  return (
    <div className="space-y-3">
      <Card>
        <CardHeader
          title="Trade history"
          subtitle="Orders, fills and their exact simulated prices"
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
        {tab === 'orders' ? (
          orders === null ? (
            <div className="space-y-1 p-3">
              {Array.from({ length: 5 }).map((_, index) => (
                <Skeleton key={index} className="h-8" />
              ))}
            </div>
          ) : orders.length === 0 ? (
            <EmptyState title="No orders yet" detail="Every order you submit, including rejected ones, is recorded here." />
          ) : (
            <div className="max-h-[calc(100vh-230px)] overflow-auto scroll-thin">
              <table className="w-full min-w-[900px]">
                <thead className="sticky top-0 bg-white/95 backdrop-blur">
                  <tr className="border-b border-ink-100">
                    <th className="th">Time</th>
                    <th className="th">Pair</th>
                    <th className="th">Side</th>
                    <th className="th">Type</th>
                    <th className="th text-right">Limit</th>
                    <th className="th text-right">Qty</th>
                    <th className="th text-right">Filled</th>
                    <th className="th text-right">Avg fill</th>
                    <th className="th text-right">Fee</th>
                    <th className="th">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-100">
                  {orders.map((order) => {
                    const meta = symbols.find((item) => item.symbol === order.symbol);
                    return (
                      <tr key={order.id} className="row-hover">
                        <td className="td text-ink-500">{fmtDateTime(order.createdAt, tz)}</td>
                        <td className="td font-medium">{order.symbol}</td>
                        <td className="td">
                          <Chip tone={order.side === 'BUY' ? 'pos' : 'neg'}>{order.side}</Chip>
                        </td>
                        <td className="td text-ink-600">{order.type === 'MARKET' ? 'Market' : 'Limit'}</td>
                        <td className="td text-right">{order.price ? fmtPrice(order.price, meta?.quotePrecision ?? 2) : '-'}</td>
                        <td className="td text-right">{fmtQty(order.quantity, meta?.basePrecision ?? 8)}</td>
                        <td className="td text-right">{fmtQty(order.filledQuantity, meta?.basePrecision ?? 8)}</td>
                        <td className="td text-right">{order.avgFillPrice ? fmtPrice(order.avgFillPrice, meta?.quotePrecision ?? 2) : '-'}</td>
                        <td className="td text-right text-ink-500">{fmtUsd(order.feePaid)}</td>
                        <td className="td">
                          <Chip tone={STATUS_TONE[order.status] ?? 'neutral'}>{order.status.replace('_', ' ').toLowerCase()}</Chip>
                          {order.rejectReason ? (
                            <span className="ml-1 text-[11px] text-ink-400" title={order.rejectReason}>
                              {order.rejectReason.split(':')[0]}
                            </span>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : fills === null ? (
          <div className="space-y-1 p-3">
            {Array.from({ length: 5 }).map((_, index) => (
              <Skeleton key={index} className="h-8" />
            ))}
          </div>
        ) : fills.length === 0 ? (
          <EmptyState title="No fills yet" detail="Each execution against the simulated order book is listed here with its own price and fee." />
        ) : (
          <div className="max-h-[calc(100vh-230px)] overflow-auto scroll-thin">
            <table className="w-full min-w-[720px]">
              <thead className="sticky top-0 bg-white/95 backdrop-blur">
                <tr className="border-b border-ink-100">
                  <th className="th">Time</th>
                  <th className="th">Pair</th>
                  <th className="th">Side</th>
                  <th className="th text-right">Price</th>
                  <th className="th text-right">Quantity</th>
                  <th className="th text-right">Value</th>
                  <th className="th text-right">Fee</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {fills.map((fill) => {
                  const meta = symbols.find((item) => item.symbol === fill.symbol);
                  return (
                    <tr key={fill.id} className="row-hover">
                      <td className="td text-ink-500">{fmtDateTime(fill.createdAt, tz)}</td>
                      <td className="td font-medium">{fill.symbol}</td>
                      <td className="td">
                        <Chip tone={fill.side === 'BUY' ? 'pos' : 'neg'}>{fill.side}</Chip>
                      </td>
                      <td className="td text-right">{fmtPrice(fill.price, meta?.quotePrecision ?? 2)}</td>
                      <td className="td text-right">{fmtQty(fill.quantity, meta?.basePrecision ?? 8)}</td>
                      <td className="td text-right">{fmtUsd(fill.quoteNotional)}</td>
                      <td className="td text-right text-ink-500">{fmtUsd(fill.fee)}</td>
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
