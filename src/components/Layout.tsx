import { useState, type ReactNode } from 'react';
import { useAccount } from '../lib/store';
import { useMarket } from '../lib/marketContext';
import { fmtSignedUsd, fmtUsd, toneTextOf } from '../lib/format';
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
  const [moreOpen, setMoreOpen] = useState(false);

  const equity = snapshot?.summary.equity ?? '0';
  const totalPnl = snapshot?.summary.totalPnl ?? '0';
  const go = (id: string) => {
    window.location.hash = `#/${id === 'dashboard' ? '' : id}`;
    setMoreOpen(false);
  };

  const primary = NAV.slice(0, 4);
  const secondary = NAV.slice(4);

  return (
    <div className="flex min-h-full flex-col bg-ink-50/40">
      <header className="sticky top-0 z-30 border-b border-ink-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-12 max-w-[1440px] items-center gap-3 px-3 sm:h-14 sm:px-5">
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
              <p className="text-[10px] uppercase tracking-[0.05em] text-ink-400">Equity</p>
              <p className="text-[13px] font-semibold tabular-nums text-ink-900">{fmtUsd(equity)}</p>
            </div>
            <div className={`hidden text-right leading-tight sm:block ${toneTextOf(totalPnl)}`}>
              <p className="text-[10px] uppercase tracking-[0.05em] text-ink-400">Total P&amp;L</p>
              <p className="text-[12.5px] font-medium tabular-nums">{fmtSignedUsd(totalPnl)}</p>
            </div>
            <StatusBadge />
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1440px] flex-1 px-3 pb-24 pt-3 sm:px-5 sm:pb-10 sm:pt-4">{children}</main>

      <footer className="mx-auto hidden w-full max-w-[1440px] items-center justify-between gap-4 px-5 pb-6 text-[11px] text-ink-400 sm:flex">
        <p>
          Trade Gorilla is an educational paper-trading simulator. Virtual funds only, no real orders, no real money. Market data from Binance public
          endpoints{status === 'LIVE' ? '' : ' (feed currently degraded)'}.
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
              className={`flex flex-col items-center gap-0.5 py-2 text-[10.5px] font-medium ${route === item.id ? 'text-ink-900' : 'text-ink-400'}`}
            >
              <span className={`h-1 w-1 rounded-full ${route === item.id ? 'bg-ink-900' : 'bg-transparent'}`} />
              {item.label.replace('Open Orders', 'Orders')}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            className={`flex flex-col items-center gap-0.5 py-2 text-[10.5px] font-medium ${secondary.some((i) => i.id === route) ? 'text-ink-900' : 'text-ink-400'}`}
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
              className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-[13px] font-medium ${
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
