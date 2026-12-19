import { useEffect, useState } from 'react';
import { useAccount } from '../lib/store';
import { useFx } from '../lib/fx';
import { fmtInr, inrInputFromUsdt, usdtFromInrInput } from '../lib/format';
import { useToast } from '../lib/toast';
import { ApiClientError } from '../lib/api';
import { formatDecimal, parseDecimal } from '../../shared/money';
import { Card, CardHeader, ErrorNote, KeyValue, Modal } from '../components/ui';

export function Settings() {
  const { snapshot, saveSettings, resetAccount, removeWatch } = useAccount();
  const fx = useFx();
  const toast = useToast();
  const account = snapshot?.account;

  const [feePercent, setFeePercent] = useState(((account?.feeBps ?? 10) / 100).toFixed(2));
  const [slippagePercent, setSlippagePercent] = useState(((account?.slippageBps ?? 0) / 100).toFixed(2));
  const [initialBalance, setInitialBalance] = useState('');
  const [balanceTouched, setBalanceTouched] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Keep the starting-balance field in rupees, and re-seed it when the rate arrives.
  useEffect(() => {
    if (!account || balanceTouched) return;
    setInitialBalance(inrInputFromUsdt(account.initialBalance, 2));
  }, [account?.initialBalance, fx.rate, balanceTouched]);

  if (!snapshot || !account) return null;

  const balanceUsdt = usdtFromInrInput(initialBalance) ?? 0n;
  const minUsdt = parseDecimal('100');
  const maxUsdt = parseDecimal('10000000');

  const saveSimulation = async () => {
    const feeBps = Math.round(Number(feePercent) * 100);
    const slippageBps = Math.round(Number(slippagePercent) * 100);
    if (!Number.isFinite(feeBps) || feeBps < 0 || feeBps > 100) {
      setError('Fee must be between 0.00% and 1.00%.');
      return;
    }
    if (!Number.isFinite(slippageBps) || slippageBps < 0 || slippageBps > 200) {
      setError('Slippage must be between 0.00% and 2.00%.');
      return;
    }
    setSavingSettings(true);
    setError(null);
    try {
      await saveSettings({ feeBps, slippageBps });
      toast.push('success', 'Saved', `Fee ${feePercent}%, slippage ${slippagePercent}%.`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not save settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const doReset = async () => {
    if (balanceUsdt < minUsdt || balanceUsdt > maxUsdt) {
      setError(`Starting balance must be between ${fmtInr(minUsdt, 0)} and ${fmtInr(maxUsdt, 0)}.`);
      return;
    }
    setResetting(true);
    setError(null);
    try {
      await resetAccount({
        initialBalance: formatDecimal(balanceUsdt),
        feeBps: Math.round(Number(feePercent) * 100),
        slippageBps: Math.round(Number(slippagePercent) * 100),
      });
      setResetOpen(false);
      toast.push('success', 'Account reset', `Fresh ${fmtInr(balanceUsdt)} balance.`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not reset the account.');
    } finally {
      setResetting(false);
    }
  };

  const rateText = fx.rateNumber ? `1 USDT = ₹${fx.rateNumber.toFixed(2)}` : 'unavailable';
  const rateFetchedText = fx.asOf
    ? new Intl.DateTimeFormat('en-GB', {
        timeZone: snapshot.tz,
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(fx.asOf))
    : '-';

  return (
    <div className="grid gap-3 sm:gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader title="Account" />
        <div className="px-4 pb-4 sm:px-5">
          <KeyValue label="Equity" value={fmtInr(snapshot.summary.equity)} />
          <KeyValue label="Starting balance" value={fmtInr(account.initialBalance)} />
          <KeyValue label="Rupee rate" value={rateText} />
          <KeyValue label="Rate source" value={fx.source ?? '-'} />
          <div className="-mt-1 flex justify-end gap-2 text-[11px]">
            <a
              className="text-ink-600 underline decoration-ink-300 underline-offset-2 hover:text-ink-900"
              href="https://www.exchangerate-api.com"
              rel="noreferrer"
              target="_blank"
            >
              Rates By Exchange Rate API
            </a>
            <a
              className="text-ink-600 underline decoration-ink-300 underline-offset-2 hover:text-ink-900"
              href="https://www.exchangerate-api.com/docs/free"
              rel="noreferrer"
              target="_blank"
              aria-label="ExchangeRate-API free endpoint documentation"
            >
              Docs
            </a>
          </div>
          <KeyValue label="Rate fetched" value={rateFetchedText} />
          <KeyValue label="Timezone" value={snapshot.tz} />
          <KeyValue label="Storage" value={snapshot.mode === 'browser' ? 'This browser' : snapshot.mode === 'supabase' ? 'Supabase' : 'Server (SQLite)'} />
        </div>
      </Card>

      <Card>
        <CardHeader title="Fees and slippage" />
        <div className="space-y-3 px-4 pb-4 sm:px-5">
          <label className="block">
            <span className="mb-1 flex items-center justify-between text-[12.5px] text-ink-600">
              Fee per trade
              <span className="text-[11px] text-ink-400">0 – 1%</span>
            </span>
            <div className="flex items-center gap-2">
              <input className="field" inputMode="decimal" value={feePercent} onChange={(event) => setFeePercent(event.target.value.replace(/[^0-9.]/g, ''))} />
              <span className="text-[12.5px] text-ink-500">%</span>
            </div>
          </label>

          <label className="block">
            <span className="mb-1 flex items-center justify-between text-[12.5px] text-ink-600">
              Extra slippage
              <span className="text-[11px] text-ink-400">0 – 2%</span>
            </span>
            <div className="flex items-center gap-2">
              <input className="field" inputMode="decimal" value={slippagePercent} onChange={(event) => setSlippagePercent(event.target.value.replace(/[^0-9.]/g, ''))} />
              <span className="text-[12.5px] text-ink-500">%</span>
            </div>
          </label>

          {error ? <ErrorNote>{error}</ErrorNote> : null}

          <button type="button" className="btn-primary w-full" onClick={() => void saveSimulation()} disabled={savingSettings}>
            {savingSettings ? 'Saving…' : 'Save'}
          </button>
        </div>
      </Card>

      <Card>
        <CardHeader title="Start over" />
        <div className="space-y-3 px-4 pb-4 sm:px-5">
          <label className="block">
            <span className="mb-1 block text-[12.5px] text-ink-600">Starting balance (₹)</span>
            <input
              className="field"
              inputMode="decimal"
              value={initialBalance}
              onChange={(event) => {
                setBalanceTouched(true);
                setInitialBalance(event.target.value.replace(/[^0-9.]/g, ''));
              }}
            />
            <p className="mt-1 text-[11px] text-ink-400">
              Between {fmtInr(minUsdt, 0)} and {fmtInr(maxUsdt, 0)}.
            </p>
          </label>
          <button type="button" className="btn-ghost w-full border-neg/30 text-neg hover:bg-neg/[0.04]" onClick={() => setResetOpen(true)}>
            Reset account…
          </button>
        </div>
      </Card>

      <Card>
        <CardHeader title="Watchlist" />
        <div className="flex flex-wrap gap-1.5 px-4 pb-4 sm:px-5">
          {snapshot.watchlist.length === 0 ? <p className="text-[12px] text-ink-400">No coins yet.</p> : null}
          {snapshot.watchlist.map((symbol) => (
            <span key={symbol} className="inline-flex items-center gap-1 rounded-md border border-ink-200 px-2 py-1 text-[12px] text-ink-700">
              {symbol}
              <button type="button" onClick={() => void removeWatch(symbol)} className="text-ink-300 hover:text-neg" aria-label={`Remove ${symbol}`}>
                ×
              </button>
            </span>
          ))}
        </div>
      </Card>

      <div className="lg:col-span-2">
        <div className="px-1 text-[11px] leading-relaxed text-ink-400">
          Paper trading only. Balances are virtual USDT; INR amounts are estimates using a daily USD/INR
          rate. No real orders are sent. Crypto prices come from Binance public market data. Not financial advice.
        </div>
      </div>

      <Modal
        open={resetOpen}
        onClose={() => (resetting ? undefined : setResetOpen(false))}
        title="Reset account?"
        footer={
          <div className="flex gap-2">
            <button type="button" className="btn-ghost flex-1" onClick={() => setResetOpen(false)} disabled={resetting}>
              Keep it
            </button>
            <button type="button" className="btn-sell flex-1" onClick={() => void doReset()} disabled={resetting}>
              {resetting ? 'Resetting…' : 'Reset'}
            </button>
          </div>
        }
      >
        <p className="text-[13px] leading-relaxed text-ink-600">
          This deletes every order, trade and holding, and starts again with <span className="font-semibold text-ink-900">{fmtInr(balanceUsdt)}</span>. It cannot be
          undone. Your watchlist is kept.
        </p>
      </Modal>
    </div>
  );
}
