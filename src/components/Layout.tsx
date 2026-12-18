import { useState, type ReactNode } from 'react';
import { useAccount } from '../lib/store';
import { useMarket } from '../lib/marketContext';
import { useFx } from '../lib/fx';
import { fmtInr } from '../lib/format';
import { StatusBadge } from './StatusBadge';
import { Modal } from './ui';

export const NAV = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'markets', label: 'Markets' },
  { id: 'trade', label: 'Trade' },
  { id: 'portfolio', label: 'Portfolio' },
  { id: 'orders', label: 'Open Orders' },
  { id: 'history', label: 'History' },
  { id: 'watchlist', label: 'Watchlist' },
  { id: 'settings', label: 'Settings' },
];

function Logo() {
  return (
    <div className="flex items-center gap-2">
      <span className="flex h-6 w-6 items-center justify-center rounded-[7px] bg-ink-900">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round">
          <path d="M4 10.5V6M8 12V4M12 9.5V7" />
        </svg>
      </span>
      <span className="text-[13px] font-semibold tracking-[-0.02em] text-ink-900 sm:text-[13.5px]">TRADE GORILLA</span>
      <span className="chip hidden border border-ink-200 bg-white text-[9.5px] uppercase tracking-[0.08em] text-ink-400 sm:inline-flex">paper</span>
    </div>
  );
}

export function Layout({ route, children }: { route: string; children: ReactNode }) {
  const { snapshot } = useAccount();
  const { status } = useMarket();
  const fx = useFx();
  const [moreOpen, setMoreOpen] = useState(false);

  const equity = snapshot?.summary.equity ?? '0';
  const go = (id: string) => {
    window.location.hash = `#/${id === 'dashboard' ? '' : id}`;
    setMoreOpen(false);
  };

  const primary = NAV.slice(0, 4);
  const secondary = NAV.slice(4);

  return (
    <div className="flex min-h-full flex-col bg-ink-50/40">
      <header className="sticky top-0 z-30 border-b border-ink-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center gap-3 px-3 sm:h-16 sm:px-6">
          <button type="button" onClick={() => go('dashboard')} className="shrink-0" aria-label="Trade Gorilla dashboard">
            <Logo />
          </button>

          <nav className="ml-2 hidden items-center gap-0.5 lg:flex">
            {NAV.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => go(item.id)}
                className={`rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium transition-colors ${
                  route === item.id ? 'bg-ink-100 text-ink-900' : 'text-ink-500 hover:bg-ink-50 hover:text-ink-800'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="ml-auto flex items-center gap-2 sm:gap-3">
            <div className="text-right leading-tight">
              <p className="text-[11px] text-ink-500">Equity</p>
              <p className="text-[14px] font-semibold tabular-nums tracking-[-0.01em] text-ink-900">{fmtInr(equity)}</p>
            </div>
            <StatusBadge />
          </div>
        </div>
        {fx.rate === null && !fx.loading ? (
          <div className="border-t border-amber-200 bg-amber-50/70 px-3 py-1 text-center text-[11px] text-amber-800">
            Rupee rate unavailable right now, so amounts are shown in USDT.
          </div>
        ) : null}
      </header>

      <main className="mx-auto w-full max-w-[1440px] flex-1 px-3 pb-24 pt-3 sm:px-6 sm:pb-10 sm:pt-5">{children}</main>

      <footer className="mx-auto hidden w-full max-w-[1440px] items-center justify-between gap-4 px-6 pb-6 text-[11px] text-ink-400 sm:flex">
        <p>
          Paper trading only: virtual funds, no real orders. Prices from Binance public data{status === 'LIVE' ? '' : ' (feed degraded)'}. Rupees are a display
          conversion of the USDT balance at the current USD/INR rate.
        </p>
        <p className="shrink-0">Not financial advice.</p>
      </footer>

      <nav className="fixed inset-x-0 bottom-0 z-30 border-t border-ink-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
        <div className="grid grid-cols-5">
          {primary.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => go(item.id)}
              className={`flex flex-col items-center gap-0.5 py-2.5 text-[11px] font-medium ${route === item.id ? 'text-ink-900' : 'text-ink-400'}`}
            >
              <span className={`h-1 w-1 rounded-full ${route === item.id ? 'bg-ink-900' : 'bg-transparent'}`} />
              {item.label.replace('Open Orders', 'Orders')}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            className={`flex flex-col items-center gap-0.5 py-2.5 text-[11px] font-medium ${secondary.some((i) => i.id === route) ? 'text-ink-900' : 'text-ink-400'}`}
          >
            <span className={`h-1 w-1 rounded-full ${secondary.some((i) => i.id === route) ? 'bg-ink-900' : 'bg-transparent'}`} />
            More
          </button>
        </div>
      </nav>

      <Modal open={moreOpen} onClose={() => setMoreOpen(false)} title="More">
        <div className="space-y-1">
          {secondary.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => go(item.id)}
              className={`flex w-full items-center justify-between rounded-lg px-3 py-3 text-[13.5px] font-medium ${
                route === item.id ? 'bg-ink-100 text-ink-900' : 'text-ink-700 hover:bg-ink-50'
              }`}
            >
              {item.label}
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="#8b95a1" strokeWidth="1.6">
                <path d="M6 3.5l4.5 4.5L6 12.5" />
              </svg>
            </button>
          ))}
        </div>
      </Modal>
    </div>
  );
}
