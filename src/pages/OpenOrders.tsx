import { useEffect, useState } from 'react';
import type { OrderDTO } from '../../shared/types';
import { api, ApiClientError } from '../lib/api';
import { useAccount } from '../lib/store';
import { useMarket } from '../lib/marketContext';
import { fmtDateTime, fmtInr, fmtInrPrice, fmtQty, timeAgo } from '../lib/format';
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
      toast.push('success', 'Order cancelled', `Reserved money for ${order.symbol} is free again.`);
      load();
    } catch (err) {
      toast.push('error', 'Could not cancel', err instanceof ApiClientError ? err.message : 'Unknown error.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-3 sm:space-y-4">
      <Card>
        <CardHeader title="Open orders" />
        {error ? (
          <div className="px-4 pb-4">
            <ErrorNote onRetry={load}>{error}</ErrorNote>
          </div>
        ) : orders === null ? (
          <div className="space-y-1 px-4 pb-4">
            {Array.from({ length: 3 }).map((_, index) => (
              <Skeleton key={index} className="h-9" />
            ))}
          </div>
        ) : orders.length === 0 ? (
          <EmptyState
            title="No working orders"
            action={
              <button type="button" className="btn-primary" onClick={() => (window.location.hash = '#/trade')}>
                Place an order
              </button>
            }
          />
        ) : (
          <div className="divide-y divide-ink-100">
            {orders.map((order) => {
              const meta = symbols.find((item) => item.symbol === order.symbol);
              const filledRatio = Number(order.filledQuantity) / Number(order.quantity || '1');
              return (
                <div key={order.id} className="px-4 py-3 sm:px-5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 text-[13.5px] font-medium text-ink-900">
                        {order.symbol.replace('USDT', '')}
                        <Chip tone={order.side === 'BUY' ? 'pos' : 'neg'}>{order.side === 'BUY' ? 'buy' : 'sell'}</Chip>
                        <span className="tabular-nums text-ink-700">{fmtInrPrice(order.price ?? '0', meta?.quotePrecision ?? 2)}</span>
                      </p>
                      <p className="mt-0.5 truncate text-[11.5px] tabular-nums text-ink-400">
                        {fmtQty(order.filledQuantity, meta?.basePrecision ?? 8)} / {fmtQty(order.quantity, meta?.basePrecision ?? 8)} {meta?.baseAsset} ·{' '}
                        {order.side === 'BUY' ? fmtInr(order.lockedAmount) : `${fmtQty(order.lockedAmount, meta?.basePrecision ?? 8)} ${meta?.baseAsset}`} reserved
                      </p>
                      <p className="text-[11px] text-ink-400" title={fmtDateTime(order.createdAt, tz)}>
                        placed {timeAgo(order.createdAt)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void cancel(order)}
                      disabled={busy === order.id}
                      className="shrink-0 rounded-lg border border-ink-200 px-2.5 py-1.5 text-[12px] font-medium text-neg hover:bg-neg/[0.04] disabled:opacity-50"
                    >
                      {busy === order.id ? 'Cancelling…' : 'Cancel'}
                    </button>
                  </div>
                  <div className="mt-2">
                    <Progress value={filledRatio} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
