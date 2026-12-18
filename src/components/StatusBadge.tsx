import { useEffect, useState } from 'react';
import { useMarket } from '../lib/marketContext';

export function StatusBadge({ withAge = true }: { withAge?: boolean }) {
  const { status, source, lastMessageAt } = useMarket();
  const [, tick] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  const age = lastMessageAt ? Math.max(0, Math.round((Date.now() - lastMessageAt) / 1000)) : null;
  const tone =
    status === 'LIVE'
      ? 'border-pos/25 bg-pos/[0.06] text-pos'
      : status === 'DELAYED'
        ? 'border-amber-300/60 bg-amber-50 text-amber-700'
        : 'border-neg/25 bg-neg/[0.05] text-neg';
  const dot = status === 'LIVE' ? 'bg-pos' : status === 'DELAYED' ? 'bg-amber-500' : 'bg-neg';
  const detail =
    status === 'LIVE'
      ? 'Live Binance public stream'
      : status === 'DELAYED'
        ? source === 'relay'
          ? 'Binance stream unreachable - showing server-relayed REST prices (about 8s behind)'
          : 'Stream open but no data for a few seconds'
        : 'No market data. Prices shown are the last known values, never invented.';

  return (
    <span
      title={detail}
      className={`inline-flex items-center gap-1.5 rounded-md border px-1.5 py-1 text-[10.5px] font-semibold uppercase tracking-[0.04em] ${tone}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dot} ${status === 'LIVE' ? 'live-dot' : ''}`} />
      {status}
      {withAge && age !== null ? <span className="font-medium normal-case tracking-normal opacity-70">{age}s</span> : null}
    </span>
  );
}

export function ConnectionNote() {
  const { status, source, reconnects } = useMarket();
  if (status === 'LIVE' && source === 'ws') return null;
  return (
    <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-[12px] leading-snug text-amber-800">
      <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
      <p>
        {status === 'OFFLINE'
          ? 'Market data is offline. Prices are frozen at their last received values; trading is blocked until the feed returns.'
          : source === 'relay'
            ? `The live Binance WebSocket is unavailable from this browser, so prices are being relayed through the Trade Gorilla server about every 8 seconds.`
            : 'The market feed stalled briefly and is reconnecting.'}
        {reconnects > 0 ? ` Reconnect attempts: ${reconnects}.` : ''}
      </p>
    </div>
  );
}
