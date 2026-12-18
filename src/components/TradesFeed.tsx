import type { TradeEvent } from '../../shared/types';
import { fmtClock, fmtInrPrice, fmtQty } from '../lib/format';

export function TradesFeed({ trades, precision, tz }: { trades: TradeEvent[]; precision: number; tz: string }) {
  if (!trades.length) {
    return <div className="px-4 py-8 text-center text-[12px] text-ink-400">Waiting for trades…</div>;
  }
  return (
    <div className="text-[12px]">
      <div className="grid grid-cols-3 gap-1 px-4 pb-1 text-[11px] text-ink-400">
        <span>Price</span>
        <span className="text-right">Size</span>
        <span className="text-right">Time</span>
      </div>
      <div className="max-h-[248px] overflow-y-auto scroll-thin">
        {trades.slice(0, 30).map((trade) => (
          <div key={trade.id} className="grid grid-cols-3 gap-1 px-4 py-[3px] tabular-nums">
            <span className={trade.isBuyerMaker ? 'text-neg' : 'text-pos'}>{fmtInrPrice(trade.price, precision)}</span>
            <span className="text-right text-ink-700">{fmtQty(trade.qty, 5)}</span>
            <span className="text-right text-ink-400">{fmtClock(trade.time, tz)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
