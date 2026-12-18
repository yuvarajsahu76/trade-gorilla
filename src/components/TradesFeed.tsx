import type { TradeEvent } from '../../shared/types';
import { fmtClock, fmtPrice, fmtQty } from '../lib/format';

export function TradesFeed({ trades, precision, tz }: { trades: TradeEvent[]; precision: number; tz: string }) {
  if (!trades.length) {
    return <div className="px-3 py-6 text-center text-[12px] text-ink-400">Waiting for trades…</div>;
  }
  return (
    <div className="text-[11.5px]">
      <div className="grid grid-cols-3 gap-1 px-3 pb-1 pt-1 text-[10px] uppercase tracking-[0.04em] text-ink-400">
        <span>Price (USDT)</span>
        <span className="text-right">Size</span>
        <span className="text-right">Time</span>
      </div>
      <div className="max-h-[268px] overflow-y-auto scroll-thin">
        {trades.slice(0, 30).map((trade) => (
          <div key={trade.id} className="grid grid-cols-3 gap-1 px-3 py-[2.5px] tabular-nums">
            <span className={trade.isBuyerMaker ? 'text-neg' : 'text-pos'}>{fmtPrice(trade.price, precision)}</span>
            <span className="text-right text-ink-700">{fmtQty(trade.qty, 5)}</span>
            <span className="text-right text-ink-400">{fmtClock(trade.time, tz)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
