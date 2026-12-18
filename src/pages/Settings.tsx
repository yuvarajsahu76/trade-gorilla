import { useState } from 'react';
import { useAccount } from '../lib/store';
import { fmtDateTime, fmtUsd } from '../lib/format';
import { useToast } from '../lib/toast';
import { ApiClientError } from '../lib/api';
import { Card, CardHeader, ErrorNote, KeyValue, Modal } from '../components/ui';

export function Settings() {
  const { snapshot, saveSettings, resetAccount, removeWatch } = useAccount();
  const toast = useToast();
  const account = snapshot?.account;

  const [feePercent, setFeePercent] = useState(((account?.feeBps ?? 10) / 100).toFixed(2));
  const [slippagePercent, setSlippagePercent] = useState(((account?.slippageBps ?? 0) / 100).toFixed(2));
  const [initialBalance, setInitialBalance] = useState(account?.initialBalance ?? '10000');
  const [savingSettings, setSavingSettings] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!snapshot || !account) return null;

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
      toast.push('success', 'Simulation settings saved', `Fee ${feePercent}%, slippage ${slippagePercent}%.`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not save settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const doReset = async () => {
    setResetting(true);
    setError(null);
    try {
      await resetAccount({ initialBalance, feeBps: Math.round(Number(feePercent) * 100), slippageBps: Math.round(Number(slippagePercent) * 100) });
      setResetOpen(false);
      toast.push('success', 'Account reset', `Fresh ${fmtUsd(initialBalance)} virtual balance. Orders and positions cleared.`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not reset the account.');
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <Card>
        <CardHeader title="Simulation settings" subtitle="Applies to new fills only; existing positions keep their recorded cost" />
        <div className="space-y-3 p-3 sm:p-4">
          <label className="block">
            <span className="mb-1 flex items-center justify-between text-[12px] text-ink-600">
              Simulated trading fee
              <span className="text-[11px] text-ink-400">0.00% – 1.00%</span>
            </span>
            <div className="flex items-center gap-2">
              <input className="field" inputMode="decimal" value={feePercent} onChange={(event) => setFeePercent(event.target.value.replace(/[^0-9.]/g, ''))} />
              <span className="text-[12px] text-ink-500">%</span>
            </div>
            <p className="mt-1 text-[11px] leading-snug text-ink-400">Charged on every fill, rounded up at the 8th decimal. Currently {account.feeBps / 100}%.</p>
          </label>

          <label className="block">
            <span className="mb-1 flex items-center justify-between text-[12px] text-ink-600">
              Extra adverse slippage
              <span className="text-[11px] text-ink-400">0.00% – 2.00%</span>
            </span>
            <div className="flex items-center gap-2">
              <input className="field" inputMode="decimal" value={slippagePercent} onChange={(event) => setSlippagePercent(event.target.value.replace(/[^0-9.]/g, ''))} />
              <span className="text-[12px] text-ink-500">%</span>
            </div>
            <p className="mt-1 text-[11px] leading-snug text-ink-400">
              Added on top of real order-book depth. Leave at 0 to fill at the actual book prices.
            </p>
          </label>

          {error ? <ErrorNote>{error}</ErrorNote> : null}

          <button type="button" className="btn-primary w-full" onClick={() => void saveSimulation()} disabled={savingSettings}>
            {savingSettings ? 'Saving…' : 'Save settings'}
          </button>
        </div>
      </Card>

      <Card>
        <CardHeader title="Reset virtual account" subtitle="Clears orders, fills, positions and history" />
        <div className="space-y-3 p-3 sm:p-4">
          <label className="block">
            <span className="mb-1 block text-[12px] text-ink-600">Starting balance (USDT)</span>
            <input className="field" inputMode="decimal" value={initialBalance} onChange={(event) => setInitialBalance(event.target.value.replace(/[^0-9.]/g, ''))} />
            <p className="mt-1 text-[11px] text-ink-400">Between 100 and 10,000,000 USDT. No deposits or withdrawals at any other time.</p>
          </label>
          <div className="rounded-lg border border-neg/20 bg-neg/[0.03] px-3 py-2 text-[11.5px] leading-snug text-ink-600">
            Resetting permanently removes this account's simulated orders, executions, holdings and transaction history. It cannot be undone.
          </div>
          <button type="button" className="btn-ghost w-full border-neg/30 text-neg hover:bg-neg/[0.04]" onClick={() => setResetOpen(true)}>
            Reset account…
          </button>
        </div>
      </Card>

      <Card>
        <CardHeader title="Watchlist" subtitle={`${snapshot.watchlist.length} pairs`} />
        <div className="flex flex-wrap gap-1.5 p-3 sm:p-4">
          {snapshot.watchlist.length === 0 ? <p className="text-[12px] text-ink-400">No pairs yet. Add some from Markets.</p> : null}
          {snapshot.watchlist.map((symbol) => (
            <span key={symbol} className="inline-flex items-center gap-1 rounded-md border border-ink-200 px-2 py-1 text-[11.5px] text-ink-700">
              {symbol}
              <button type="button" onClick={() => void removeWatch(symbol)} className="text-ink-300 hover:text-neg" aria-label={`Remove ${symbol}`}>
                ×
              </button>
            </span>
          ))}
        </div>
      </Card>

      <Card>
        <CardHeader title="Account" subtitle="How this build stores your paper account" />
        <div className="p-3 sm:p-4">
          <KeyValue
            label="Storage mode"
            value={snapshot.mode === 'supabase' ? 'Supabase Postgres' : snapshot.mode === 'browser' ? 'This browser (IndexedDB)' : 'Local SQLite (server-side)'}
          />
          <KeyValue label="Authentication" value={snapshot.authMode === 'supabase' ? 'Supabase Auth' : 'Single local account'} />
          <KeyValue label="Timezone" value={snapshot.tz} />
          <KeyValue label="Session started" value={account.dayStartDate} />
          <KeyValue label="Starting balance" value={`${fmtUsd(account.initialBalance)} USDT`} />
          <KeyValue label="Account created" value={fmtDateTime(account.createdAt, snapshot.tz)} />
          <p className="mt-2 text-[11px] leading-snug text-ink-400">
            {snapshot.mode === 'browser'
              ? 'Everything runs in this browser tab against live Binance market data. The account is saved in IndexedDB, so a reload keeps it; clearing site data starts a fresh 10,000 USDT account.'
              : 'All balance-changing operations run on the server inside a database transaction. The browser never sends balances and cannot set prices.'}
          </p>
        </div>
      </Card>

      <div className="lg:col-span-2">
        <div className="card px-3 py-3 text-[11.5px] leading-relaxed text-ink-500 sm:px-4">
          <p className="font-medium text-ink-700">Educational simulation disclaimer</p>
          <p className="mt-1">
            Trade Gorilla is a paper-trading simulator for learning. All balances, orders and fills are virtual; no real funds are involved and no orders are
            sent to any exchange. Market prices, order-book depth and trades come from Binance public market data (data-api.binance.vision). Simulated
            fills cannot reproduce real execution, latency, fees, funding or liquidity, and past market behaviour is not a guide to future results.
            Nothing here is financial advice.
          </p>
        </div>
      </div>

      <Modal
        open={resetOpen}
        onClose={() => (resetting ? undefined : setResetOpen(false))}
        title="Reset this paper account?"
        footer={
          <div className="flex gap-2">
            <button type="button" className="btn-ghost flex-1" onClick={() => setResetOpen(false)} disabled={resetting}>
              Keep my account
            </button>
            <button type="button" className="btn-sell flex-1" onClick={() => void doReset()} disabled={resetting}>
              {resetting ? 'Resetting…' : 'Yes, reset'}
            </button>
          </div>
        }
      >
        <p className="text-[12.5px] leading-relaxed text-ink-600">
          This deletes every simulated order, fill and holding, and starts again with <span className="font-semibold text-ink-900">{fmtUsd(initialBalance)} USDT</span>{' '}
          using the fee and slippage currently in the form. Your watchlist is kept.
        </p>
      </Modal>
    </div>
  );
}
