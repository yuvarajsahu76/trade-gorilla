import { useEffect, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { KlineEvent, SymbolMeta, Timeframe } from '../../shared/types';
import { fetchKlines, type Candle } from '../lib/market';
import { useFx } from '../lib/fx';
import { ErrorNote, Spinner } from './ui';

const UP = '#0f9d58';
const DOWN = '#d93025';

export function PriceChart({
  symbol,
  timeframe,
  meta,
  kline,
  height = 340,
}: {
  symbol: string;
  timeframe: Timeframe;
  meta: SymbolMeta | null;
  kline: KlineEvent | null;
  height?: number;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volumeRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const lastRef = useRef<Candle | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  // Candles arrive in USDT; the chart is drawn in rupees.
  const fx = useFx();
  const mult = fx.rateNumber ?? 1;

  useEffect(() => {
    const element = holder.current;
    if (!element) return;
    const chart = createChart(element, {
      width: element.clientWidth,
      height,
      layout: {
        background: { type: ColorType.Solid, color: '#ffffff' },
        textColor: '#5b6572',
        fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif',
        fontSize: 11,
        attributionLogo: false,
      },
      grid: { vertLines: { color: '#f1f3f6' }, horzLines: { color: '#f1f3f6' } },
      rightPriceScale: { borderColor: '#e6e9ee', scaleMargins: { top: 0.08, bottom: 0.26 }, entireTextOnly: true, minimumWidth: 78 },
      timeScale: { borderColor: '#e6e9ee', timeVisible: true, secondsVisible: false, rightOffset: 4, barSpacing: 7 },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: '#c3cad3', width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#0b0d10' },
        horzLine: { color: '#c3cad3', width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#0b0d10' },
      },
      localization: { locale: 'en-US' },
      handleScale: { axisPressedMouseMove: { time: true, price: false } },
    });
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: UP,
      downColor: DOWN,
      borderVisible: false,
      wickUpColor: UP,
      wickDownColor: DOWN,
      priceFormat: {
        type: 'custom',
        minMove: 0.01,
        formatter: (price: number) => {
          const abs = Math.abs(price);
          if (abs >= 1e7) return `₹${(price / 1e7).toFixed(2)}Cr`;
          if (abs >= 1e5) return `₹${(price / 1e5).toFixed(2)}L`;
          return `₹${price.toFixed(2)}`;
        },
      },
    });
    const volume = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
      lastValueVisible: false,
      priceLineVisible: false,
    });
    chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });

    chartRef.current = chart;
    candleRef.current = candles;
    volumeRef.current = volume;

    const observer = new ResizeObserver(() => {
      if (!holder.current) return;
      chart.applyOptions({ width: holder.current.clientWidth });
    });
    observer.observe(element);

    return () => {
      observer.disconnect();
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      volumeRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [height, meta?.quotePrecision]);

  useEffect(() => {
    let cancelled = false;
    setState('loading');
    fetchKlines(symbol, timeframe, 500)
      .then((candles) => {
        if (cancelled || !candleRef.current || !volumeRef.current) return;
        candleRef.current.setData(
          candles.map((c) => ({ time: c.time as UTCTimestamp, open: c.open * mult, high: c.high * mult, low: c.low * mult, close: c.close * mult })),
        );
        volumeRef.current.setData(
          candles.map((c) => ({ time: c.time as UTCTimestamp, value: c.volume, color: c.close >= c.open ? 'rgba(15,157,88,0.25)' : 'rgba(217,48,37,0.22)' })),
        );
        lastRef.current = candles[candles.length - 1] ?? null;
        chartRef.current?.timeScale().fitContent();
        setState('ready');
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setState('error');
        setError(err instanceof Error ? err.message : 'Could not load candles.');
      });
    return () => {
      cancelled = true;
    };
  }, [symbol, timeframe, reloadKey, mult]);

  // Refresh periodically so timeframes other than 1m stay current without a stream.
  useEffect(() => {
    if (timeframe === '1m') return;
    const timer = setInterval(() => setReloadKey((k) => k + 1), 20000);
    return () => clearInterval(timer);
  }, [timeframe]);

  useEffect(() => {
    if (!kline || kline.symbol !== symbol || kline.interval !== timeframe) return;
    if (!candleRef.current || !volumeRef.current) return;
    const candle: Candle = {
      time: Math.floor(kline.openTime / 1000),
      open: Number(kline.open) * mult,
      high: Number(kline.high) * mult,
      low: Number(kline.low) * mult,
      close: Number(kline.close) * mult,
      volume: Number(kline.volume),
    };
    candleRef.current.update({ time: candle.time as UTCTimestamp, open: candle.open, high: candle.high, low: candle.low, close: candle.close });
    volumeRef.current.update({
      time: candle.time as UTCTimestamp,
      value: candle.volume,
      color: candle.close >= candle.open ? 'rgba(15,157,88,0.25)' : 'rgba(217,48,37,0.22)',
    });
  }, [kline, symbol, timeframe, mult]);

  return (
    <div className="relative">
      <div ref={holder} className="w-full" style={{ height }} />
      {state === 'loading' ? (
        <div className="absolute inset-0 flex items-center justify-center gap-2 bg-white/70 text-[12px] text-ink-500">
          <Spinner /> Loading candles…
        </div>
      ) : null}
      {state === 'error' ? (
        <div className="absolute inset-x-3 bottom-3">
          <ErrorNote onRetry={() => setReloadKey((k) => k + 1)}>{error ?? 'Candles unavailable.'}</ErrorNote>
        </div>
      ) : null}
    </div>
  );
}
