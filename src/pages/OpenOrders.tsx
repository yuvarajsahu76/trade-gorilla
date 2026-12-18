import { useEffect, useState } from 'react';
import type { OrderDTO } from '../../shared/types';
import { api, ApiClientError } from '../lib/api';
import { useAccount } from '../lib/store';
import { useMarket } from '../lib/marketContext';
import { fmtDateTime, fmtPrice, fmtQty, fmtUsd, timeAgo } from '../lib/format';
import { useToast } from '../lib/toast';
import { Card, CardHeader, Chip, EmptyState, ErrorNote, Progress, Skeleton } from '../components/ui';

export function OpenOrders() {
  const { snapshot, cancelOrder } = useAccount();
  const { symbols } = useMarket();
  const toast = useToast();
  const [orders, setOrders] = useState<OrderDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const tz = snapshot?.tz ?? 'Asia/Kolkata';

  const load = () => {
    api
      .orders('open')
      .then((response) => {
        setOrders(response.orders);
        setError(null);
      })
      .catch((err: unknown) => setError(err instanceof ApiClientError ? err.message : 'Could not load open orders.'));
  };

  useEffect(() => {
    load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, []);

  const cancel = async (order: OrderDTO) => {
    setBusy(order.id);
    try {
      await cancelOrder(order.id);
      toast.push('success', 'Order cancelled', `Reserved funds for ${order.symbol} were released.`);
      load();
    } catch (err) {
      toast.push('error', 'Could not cancel', err instanceof ApiClientError ? err.message : 'Unknown error.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-3">
      <Card>
        <CardHeader title="Open orders" subtitle="Limit orders waiting for the market to reach your price" />
        {error ? (
          <div className="p-3">
            <ErrorNote onRetry={load}>{error}</ErrorNote>
          </div>
        ) : orders === null ? (
          <div className="space-y-1 p-3">
            {Array.from({ length: 3 }).map((_, index) => (
              <Skeleton key={index} className="h-8" />
            ))}
          </div>
        ) : orders.length === 0 ? (
          <EmptyState
            title="No working orders"
            detail="Limit orders appear here until they fill or you cancel them. Market orders fill immediately and never rest."
            action={
              <button type="button" className="btn-primary" onClick={() => (window.location.hash = '#/trade')}>
                Place an order
              </button>
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px]">
              <thead className="bg-ink-50/60">
                <tr>
                  <th className="th">Pair</th>
                  <th className="th">Side</th>
                  <th className="th text-right">Limit price</th>
                  <th className="th text-right">Quantity</th>
                  <th className="th text-right">Filled</th>
                  <th className="th w-28">Progress</th>
                  <th className="th text-right">Reserved</th>
                  <th className="th text-right">Placed</th>
                  <th className="th text-right"> </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {orders.map((order) => {
                  const meta = symbols.find((item) => item.symbol === order.symbol);
                  const filledRatio = Number(order.filledQuantity) / Number(order.quantity || '1');
                  return (
                    <tr key={order.id} className="row-hover">
                      <td className="td font-medium">{order.symbol}</td>
                      <td className="td">
                        <Chip tone={order.side === 'BUY' ? 'pos' : 'neg'}>{order.side}</Chip>
                      </td>
                      <td className="td text-right">{fmtPrice(order.price ?? '0', meta?.quotePrecision ?? 2)}</td>
                      <td className="td text-right">{fmtQty(order.quantity, meta?.basePrecision ?? 8)}</td>
                      <td className="td text-right">{fmtQty(order.filledQuantity, meta?.basePrecision ?? 8)}</td>
                      <td className="td">
                        <Progress value={filledRatio} />
                      </td>
                      <td className="td text-right text-ink-600">
                        {order.side === 'BUY' ? `${fmtUsd(order.lockedAmount)}` : `${fmtQty(order.lockedAmount, meta?.basePrecision ?? 8)} ${meta?.baseAsset ?? ''}`}
                      </td>
                      <td className="td text-right text-ink-500" title={fmtDateTime(order.createdAt, tz)}>
                        {timeAgo(order.createdAt)}
                      </td>
                      <td className="td text-right">
                        <button
                          type="button"
                          onClick={() => void cancel(order)}
                          disabled={busy === order.id}
                          className="rounded-md border border-ink-200 px-2 py-1 text-[11.5px] font-medium text-neg hover:bg-neg/[0.04] disabled:opacity-50"
                        >
                          {busy === order.id ? 'Cancelling…' : 'Cancel'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="text-[11px] leading-snug text-ink-400">
        Reserved amounts are held back from your available balance so the same funds cannot be spent twice. Cancelling releases them immediately.
      </p>
    </div>
  );
}
