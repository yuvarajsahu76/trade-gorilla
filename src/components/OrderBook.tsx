import { useMemo } from 'react';
import type { DepthEvent } from '../../shared/types';
import { parseDecimal } from '../../shared/money';
import { fmtInrPrice, fmtQty } from '../lib/format';

interface Row {
  price: string;
  qty: string;
  cum: number;
}

function buildRows(levels: [string, string][], reverse: boolean): Row[] {
  const rows: Row[] = [];
  let cum = 0;
  for (const [price, qty] of levels.slice(0, 10)) {
    cum += Number(qty);
    rows.push({ price, qty, cum });
  }
  return reverse ? rows.reverse() : rows;
}

export function OrderBook({ book, precision }: { book: DepthEvent | null; precision: number }) {
  const { asks, bids, maxCum, spreadBps } = useMemo(() => {
    if (!book) return { asks: [] as Row[], bids: [] as Row[], maxCum: 0, spreadBps: null as number | null };
    const askRows = buildRows(book.asks, true);
    const bidRows = buildRows(book.bids, false);
    const max = Math.max(1, ...askRows.map((r) => r.cum), ...bidRows.map((r) => r.cum));
    let bps: number | null = null;
    if (book.asks[0] && book.bids[0]) {
      const diff = parseDecimal(book.asks[0][0]) - parseDecimal(book.bids[0][0]);
      const mid = (Number(book.asks[0][0]) + Number(book.bids[0][0])) / 2;
      bps = mid > 0 ? (Number(diff) / 1e8 / mid) * 10000 : null;
    }
    return { asks: askRows, bids: bidRows, maxCum: max, spreadBps: bps };
  }, [book, precision]);

  if (!book) {
    return <div className="px-4 py-8 text-center text-[12px] text-ink-400">Waiting for prices…</div>;
  }

  return (
    <div className="text-[12px]">
      <div className="grid grid-cols-3 gap-1 px-4 pb-1 text-[11px] text-ink-400">
        <span>Price</span>
        <span className="text-right">Size</span>
        <span className="text-right">Total</span>
      </div>
      <div>
        {asks.map((row) => (
          <div key={`a-${row.price}-${row.qty}`} className="relative grid grid-cols-3 gap-1 px-4 py-[3px] tabular-nums">
            <span className="absolute inset-y-[1px] right-0 bg-neg/[0.07]" style={{ width: `${(row.cum / maxCum) * 100}%` }} />
            <span className="relative text-neg">{fmtInrPrice(row.price, precision)}</span>
            <span className="relative text-right text-ink-700">{fmtQty(row.qty, 5)}</span>
            <span className="relative text-right text-ink-400">{row.cum.toFixed(3)}</span>
          </div>
        ))}
      </div>
      <div className="my-1 flex items-center justify-between border-y border-ink-100 bg-ink-50/60 px-4 py-2">
        <span className="text-[13px] font-semibold tabular-nums text-ink-900">{fmtInrPrice(book.asks[0]?.[0] ?? book.bids[0]?.[0] ?? '0', precision)}</span>
        <span className="text-[11px] text-ink-400">{spreadBps !== null ? `spread ${spreadBps.toFixed(2)} bps` : ''}</span>
      </div>
      <div>
        {bids.map((row) => (
          <div key={`b-${row.price}-${row.qty}`} className="relative grid grid-cols-3 gap-1 px-4 py-[3px] tabular-nums">
            <span className="absolute inset-y-[1px] right-0 bg-pos/[0.07]" style={{ width: `${(row.cum / maxCum) * 100}%` }} />
            <span className="relative text-pos">{fmtInrPrice(row.price, precision)}</span>
            <span className="relative text-right text-ink-700">{fmtQty(row.qty, 5)}</span>
            <span className="relative text-right text-ink-400">{row.cum.toFixed(3)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
