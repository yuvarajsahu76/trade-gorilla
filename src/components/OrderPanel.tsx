import { useEffect, useMemo, useState } from 'react';
import type { Side, DepthEvent } from '../../shared/types';
import {
  averagePrice,
  planFills,
  validateNotional,
  validatePrice,
  validateQuantity,
  type ValidationError,
} from '../../shared/engine';
import { add, floorDiv, formatDecimal, parseDecimal, percentOf, sub } from '../../shared/money';
import { useAccount } from '../lib/store';
import { useMarket } from '../lib/marketContext';
import { useToast } from '../lib/toast';
import { fetchDepth } from '../lib/market';
import { ApiClientError } from '../lib/api';
import { fmtInr, fmtInrPrice, fmtQty, inrInputFromUsdt, snapToTick, units, usdtFromInrInput } from '../lib/format';
import { KeyValue, Modal, Segmented, Spinner } from './ui';

type OrderType = 'MARKET' | 'LIMIT';

export function OrderPanel() {
  const { snapshot, placeOrder } = useAccount();
  const { symbol, meta, book: liveBook, status } = useMarket();
  const toast = useToast();

  const [side, setSide] = useState<Side>('BUY');
  const [type, setType] = useState<OrderType>('MARKET');
  const [qty, setQty] = useState('');
  const [priceInr, setPriceInr] = useState('');
  const [fallbackBook, setFallbackBook] = useState<DepthEvent | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const book = liveBook ?? fallbackBook;

  // When the WebSocket is down we still need a book to estimate against.
  useEffect(() => {
    if (liveBook || !symbol) return;
    let cancelled = false;
    const load = () =>
      fetchDepth(symbol, 20)
        .then((depth) => {
          if (!cancelled) setFallbackBook(depth);
        })
        .catch(() => undefined);
    void load();
    const timer = setInterval(load, 6000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [liveBook, symbol]);

  useEffect(() => {
    setQty('');
    setPriceInr('');
    setFormError(null);
  }, [symbol]);

  const account = snapshot?.account;
  const feeBps = account?.feeBps ?? 10;
  const slippageBps = account?.slippageBps ?? 0;
  const usdtFree = units(account?.usdtFree ?? '0') ?? 0n;
  const holding = snapshot?.holdings.find((h) => h.asset === meta?.baseAsset);
  const baseAvailable = holding ? sub(units(holding.quantity) ?? 0n, units(holding.lockedQuantity) ?? 0n) : 0n;

  const precision = meta?.quotePrecision ?? 2;
  const tick = meta ? parseDecimal(meta.tickSize) : 1n;
  const qtyUnits = units(qty) ?? 0n;
  // The limit price is typed in rupees and snapped to the pair's USDT tick before it is used.
  const typedPriceUsdt = usdtFromInrInput(priceInr);
  const priceUnits = typedPriceUsdt === null ? 0n : snapToTick(typedPriceUsdt, tick);

  const plan = useMemo(() => {
    if (!book || !meta || qtyUnits <= 0n) return null;
    const levels = {
      bids: book.bids.map(([p, q]) => ({ price: parseDecimal(p), qty: parseDecimal(q) })),
      asks: book.asks.map(([p, q]) => ({ price: parseDecimal(p), qty: parseDecimal(q) })),
    };
    return planFills({
      side,
      quantity: qtyUnits,
      book: levels,
      feeBps,
      slippageBps,
      limitPrice: type === 'LIMIT' && priceUnits > 0n ? priceUnits : undefined,
    });
  }, [book, meta, qtyUnits, priceUnits, side, type, feeBps, slippageBps]);

  const estAvg = plan ? averagePrice(plan) : null;
  const notional = plan?.notional ?? 0n;
  const fee = plan?.fee ?? 0n;
  const totalCost = add(notional, fee);
  const netProceeds = sub(notional, fee);
  const bestAsk = book?.asks[0] ? parseDecimal(book.asks[0][0]) : null;
  const bestBid = book?.bids[0] ? parseDecimal(book.bids[0][0]) : null;

  const errors: ValidationError[] = [];
  if (meta) {
    if (qty.trim()) {
      const qtyCheck = validateQuantity(meta, qtyUnits);
      if (!qtyCheck.ok) errors.push(qtyCheck);
    }
    if (type === 'LIMIT' && priceInr.trim()) {
      const priceCheck = validatePrice(meta, priceUnits);
      if (!priceCheck.ok) errors.push(priceCheck);
    }
    if (type === 'LIMIT' && qtyUnits > 0n && priceUnits > 0n) {
      const notionalCheck = validateNotional(meta, qtyUnits, priceUnits);
      if (!notionalCheck.ok) {
        errors.push({
          ok: false,
          code: 'MIN_NOTIONAL',
          message: `Order value must be at least ${fmtInr(meta.minNotional)} (this one is ${fmtInr(notional)}).`,
        });
      }
    }
    if (side === 'BUY' && plan && plan.fills.length > 0 && totalCost > usdtFree) {
      errors.push({
        ok: false,
        code: 'INSUFFICIENT_BALANCE',
        message: `This needs about ${fmtInr(totalCost)}. You have ${fmtInr(usdtFree)}.`,
      });
    }
    if (side === 'SELL' && qtyUnits > baseAvailable) {
      errors.push({
        ok: false,
        code: 'INSUFFICIENT_HOLDINGS',
        message: `You can sell at most ${fmtQty(baseAvailable, meta.basePrecision)} ${meta.baseAsset}.`,
      });
    }
    if (type === 'LIMIT' && plan && plan.fills.length === 0 && priceUnits > 0n && qtyUnits > 0n && side === 'BUY' && bestAsk && priceUnits < bestAsk) {
      errors.push({
        ok: false,
        code: 'NO_LIQUIDITY',
        message: `This buy sits below the market (best ${fmtInrPrice(bestAsk, precision)}). It waits until the price comes down.`,
      });
    }
  }

  const blocking = errors.filter((e) => !(e.code === 'NO_LIQUIDITY' && type === 'LIMIT'));
  const ready = Boolean(meta) && qtyUnits > 0n && blocking.length === 0 && status !== 'OFFLINE';

  const applyPercent = (percent: number) => {
    if (!meta) return;
    const step = parseDecimal(meta.stepSize);
    if (side === 'BUY') {
      const reference = type === 'LIMIT' && priceUnits > 0n ? priceUnits : (estAvg ?? bestAsk);
      if (!reference || reference <= 0n) return;
      let budget = percentOf(usdtFree, percent);
      budget = floorDiv(budget * 10000n, BigInt(10000 + feeBps));
      let next = floorDiv(budget, reference);
      next = (next / step) * step;
      setQty(next > 0n ? formatDecimal(next) : '');
    } else {
      let next = percentOf(baseAvailable, percent);
      next = (next / step) * step;
      setQty(next > 0n ? formatDecimal(next) : '');
    }
  };

  const useBestPrice = () => {
    const reference = side === 'BUY' ? bestAsk : bestBid;
    if (reference) setPriceInr(inrInputFromUsdt(reference, 6));
  };

  const submit = async () => {
    if (!meta || submitting) return;
    setSubmitting(true);
    setFormError(null);
    const clientOrderId = crypto.randomUUID();
    try {
      const response = await placeOrder({
        clientOrderId,
        symbol,
        side,
        type,
        quantity: formatDecimal(qtyUnits),
        ...(type === 'LIMIT' ? { price: formatDecimal(priceUnits) } : {}),
      });
      if (response.duplicate) {
        toast.push('info', 'Already submitted', 'This order was not placed twice.');
      } else if (response.order.status === 'FILLED') {
        const fillPrice = response.executions[0]?.price;
        toast.push(
          'success',
          `${side === 'BUY' ? 'Bought' : 'Sold'} ${fmtQty(response.order.filledQuantity, meta.basePrecision)} ${meta.baseAsset}`,
          `${fillPrice ? `at about ${fmtInrPrice(fillPrice, precision)}. ` : ''}Fee ${fmtInr(response.order.feePaid)}.`,
        );
      } else if (response.order.status === 'PARTIALLY_FILLED' || response.order.status === 'EXPIRED') {
        toast.push('info', 'Partially filled', response.warnings.join(' ') || 'The book could not fill the whole order.');
      } else {
        toast.push('success', 'Order placed', `${fmtQty(response.order.quantity, meta.basePrecision)} ${meta.baseAsset} at ${fmtInrPrice(response.order.price ?? '0', precision)}.`);
      }
      setReviewing(false);
      setQty('');
    } catch (error) {
      const message = error instanceof ApiClientError ? error.message : 'Order could not be placed.';
      setFormError(message);
      toast.push('error', 'Order rejected', message);
    } finally {
      setSubmitting(false);
    }
  };

  const availableLabel = side === 'BUY' ? fmtInr(usdtFree) : `${fmtQty(baseAvailable, meta?.basePrecision ?? 8)} ${meta?.baseAsset ?? ''}`;

  return (
    <div className="card">
      <div className="flex items-center justify-between px-4 py-3">
        <span className="text-[14px] font-semibold text-ink-900">Buy / Sell</span>
        <span className="text-[11.5px] text-ink-400">{(feeBps / 100).toFixed(2)}% fee</span>
      </div>

      <div className="space-y-3 px-4 pb-4">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setSide('BUY')}
            className={`rounded-lg py-2.5 text-[13.5px] font-semibold transition-colors ${side === 'BUY' ? 'bg-pos text-white' : 'bg-ink-100 text-ink-600 hover:bg-ink-200/70'}`}
          >
            Buy
          </button>
          <button
            type="button"
            onClick={() => setSide('SELL')}
            className={`rounded-lg py-2.5 text-[13.5px] font-semibold transition-colors ${side === 'SELL' ? 'bg-neg text-white' : 'bg-ink-100 text-ink-600 hover:bg-ink-200/70'}`}
          >
            Sell
          </button>
        </div>

        <Segmented<OrderType>
          className="w-full"
          options={[
            { value: 'MARKET', label: 'Market' },
            { value: 'LIMIT', label: 'Limit' },
          ]}
          value={type}
          onChange={(next) => {
            setType(next);
            setFormError(null);
            if (next === 'LIMIT' && !priceInr && bestAsk) setPriceInr(inrInputFromUsdt(bestAsk, 6));
          }}
        />

        {type === 'LIMIT' ? (
          <label className="block">
            <span className="mb-1 flex items-center justify-between text-[12px] text-ink-500">
              Price (₹)
              <button type="button" onClick={useBestPrice} className="text-[11.5px] font-medium text-ink-700 underline underline-offset-2">
                market price
              </button>
            </span>
            <input
              className="field"
              inputMode="decimal"
              value={priceInr}
              onChange={(event) => setPriceInr(event.target.value.replace(/[^0-9.]/g, ''))}
              placeholder="0.00"
              aria-label="Limit price in rupees"
            />
          </label>
        ) : null}

        <label className="block">
          <span className="mb-1 flex items-center justify-between text-[12px] text-ink-500">
            Amount ({meta?.baseAsset ?? ''})
            <span className="tabular-nums">{availableLabel}</span>
          </span>
          <input
            className="field"
            inputMode="decimal"
            value={qty}
            onChange={(event) => setQty(event.target.value.replace(/[^0-9.]/g, ''))}
            placeholder={`min ${meta?.minQty ?? '0'}`}
            aria-label="Amount"
          />
        </label>

        <div className="grid grid-cols-4 gap-1.5">
          {[25, 50, 75, 100].map((percent) => (
            <button
              key={percent}
              type="button"
              onClick={() => applyPercent(percent)}
              className="rounded-md border border-ink-200 py-1.5 text-[11.5px] font-medium text-ink-600 hover:bg-ink-50"
            >
              {percent}%
            </button>
          ))}
        </div>

        <div className="rounded-xl bg-ink-50/80 px-3 py-2">
          <KeyValue label="Price" value={estAvg ? fmtInrPrice(estAvg, precision) : '-'} />
          <KeyValue label="Value" value={notional > 0n ? fmtInr(notional) : '-'} />
          <KeyValue label="Fee" value={fee > 0n ? fmtInr(fee) : '-'} />
          <div className="mt-1 border-t border-ink-200/70 pt-1">
            <KeyValue
              label={side === 'BUY' ? 'You pay' : 'You get'}
              value={plan && plan.fills.length ? fmtInr(side === 'BUY' ? totalCost : netProceeds) : '-'}
              tone="text-ink-900 font-semibold text-[14px]"
            />
          </div>
          {plan && plan.remaining > 0n && plan.fills.length > 0 ? (
            <p className="mt-1 text-[11px] leading-snug text-amber-700">Only {fmtQty(plan.filledQty, meta?.basePrecision ?? 8)} {meta?.baseAsset} available at this price.</p>
          ) : null}
        </div>

        {errors.length ? (
          <ul className="space-y-1">
            {errors.map((error) => (
              <li key={error.code + error.message} className="flex items-start gap-1.5 text-[11.5px] leading-snug text-ink-600">
                <span className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${error.code === 'NO_LIQUIDITY' ? 'bg-amber-500' : 'bg-neg'}`} />
                {error.message}
              </li>
            ))}
          </ul>
        ) : null}

        {formError ? <p className="rounded-md bg-neg/[0.06] px-2 py-1.5 text-[11.5px] leading-snug text-neg">{formError}</p> : null}

        <button type="button" disabled={!ready} onClick={() => setReviewing(true)} className={`w-full py-3 text-[14px] font-semibold ${side === 'BUY' ? 'btn-buy' : 'btn-sell'}`}>
          {side === 'BUY' ? 'Buy' : 'Sell'} {meta?.baseAsset ?? ''}
        </button>
      </div>

      <Modal
        open={reviewing}
        onClose={() => (submitting ? undefined : setReviewing(false))}
        title="Confirm order"
        footer={
          <div className="flex gap-2">
            <button type="button" className="btn-ghost flex-1" onClick={() => setReviewing(false)} disabled={submitting}>
              Cancel
            </button>
            <button type="button" className={`flex-1 ${side === 'BUY' ? 'btn-buy' : 'btn-sell'}`} onClick={() => void submit()} disabled={submitting}>
              {submitting ? <Spinner className="text-white" /> : null}
              {submitting ? 'Placing…' : 'Confirm'}
            </button>
          </div>
        }
      >
        <div className="space-y-1">
          <KeyValue label="Pair" value={symbol} />
          <KeyValue label="Side" value={side === 'BUY' ? 'Buy' : 'Sell'} tone={side === 'BUY' ? 'text-pos' : 'text-neg'} />
          <KeyValue label="Type" value={type === 'MARKET' ? 'Market' : 'Limit'} />
          <KeyValue label="Amount" value={`${fmtQty(qtyUnits, meta?.basePrecision ?? 8)} ${meta?.baseAsset ?? ''}`} />
          {type === 'LIMIT' ? <KeyValue label="Limit price" value={fmtInrPrice(priceUnits, precision)} /> : null}
          <KeyValue label="Price" value={estAvg ? fmtInrPrice(estAvg, precision) : '-'} />
          <KeyValue label="Value" value={fmtInr(notional)} />
          <KeyValue label={`Fee (${(feeBps / 100).toFixed(2)}%)`} value={fmtInr(fee)} />
          <div className="mt-1 border-t border-ink-100 pt-1">
            <KeyValue
              label={side === 'BUY' ? 'You pay' : 'You get'}
              value={fmtInr(side === 'BUY' ? totalCost : netProceeds)}
              tone="font-semibold text-ink-900 text-[14px]"
            />
          </div>
          <p className="pt-2 text-[11.5px] leading-snug text-ink-400">Paper trade, virtual funds. Fills use the live order book.</p>
        </div>
      </Modal>
    </div>
  );
}
