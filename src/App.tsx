import { useEffect, useState } from 'react';
import { AccountProvider, useAccount } from './lib/store';
import { MarketProvider } from './lib/marketContext';
import { ToastProvider } from './lib/toast';
import { Layout } from './components/Layout';
import { Dashboard } from './pages/Dashboard';
import { Markets } from './pages/Markets';
import { Trade } from './pages/Trade';
import { Portfolio } from './pages/Portfolio';
import { OpenOrders } from './pages/OpenOrders';
import { History } from './pages/History';
import { Watchlist } from './pages/Watchlist';
import { Settings } from './pages/Settings';
import { authEnabled, getEmail, getToken, signIn, signOut, signUp } from './lib/auth';
import { startFx } from './lib/fx';
import { ErrorNote, Spinner } from './components/ui';

function currentRoute(): string {
  const hash = window.location.hash.replace(/^#\/?/, '').split('?')[0];
  const known = ['dashboard', 'markets', 'trade', 'portfolio', 'orders', 'history', 'watchlist', 'settings'];
  return known.includes(hash) ? hash : 'dashboard';
}

function AuthScreen() {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'signin') await signIn(email, password);
      else await signUp(email, password);
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-full items-center justify-center bg-ink-50/50 px-4">
      <div className="w-full max-w-sm">
        <div className="mb-4 flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-[8px] bg-ink-900">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round">
              <path d="M4 10.5V6M8 12V4M12 9.5V7" />
            </svg>
          </span>
          <span className="text-[15px] font-semibold tracking-[-0.02em] text-ink-900">TRADE GORILLA</span>
        </div>
        <form onSubmit={submit} className="card space-y-3 p-4">
          <div>
            <h1 className="text-[15px] font-semibold text-ink-900">{mode === 'signin' ? 'Sign in' : 'Create your account'}</h1>
            <p className="mt-0.5 text-[12px] text-ink-500">Paper trading only. Virtual funds, no real orders.</p>
          </div>
          <label className="block">
            <span className="mb-1 block text-[11px] text-ink-500">Email</span>
            <input className="field" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" />
          </label>
          <label className="block">
            <span className="mb-1 block text-[11px] text-ink-500">Password</span>
            <input
              className="field"
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
            />
          </label>
          {error ? <ErrorNote>{error}</ErrorNote> : null}
          <button type="submit" className="btn-primary w-full" disabled={busy}>
            {busy ? <Spinner className="text-white" /> : null}
            {mode === 'signin' ? 'Sign in' : 'Create account'}
          </button>
          <button type="button" className="w-full text-[12px] text-ink-500 underline underline-offset-2" onClick={() => setMode(mode === 'signin' ? 'signup' : 'signin')}>
            {mode === 'signin' ? 'Need an account? Sign up' : 'Already have an account? Sign in'}
          </button>
        </form>
      </div>
    </div>
  );
}

function Boot({ message, error, onRetry }: { message: string; error?: string | null; onRetry?: () => void }) {
  return (
    <div className="flex min-h-full items-center justify-center px-4">
      <div className="w-full max-w-sm space-y-2 text-center">
        {error ? (
          <>
            <ErrorNote onRetry={onRetry}>{error}</ErrorNote>
            <p className="text-[11.5px] leading-snug text-ink-400">
              Start the server with <code className="rounded bg-ink-100 px-1 py-0.5">npm run dev</code> (or <code className="rounded bg-ink-100 px-1 py-0.5">npm start</code>{' '}
              after a build) and reload.
            </p>
          </>
        ) : (
          <div className="flex items-center justify-center gap-2 text-[12.5px] text-ink-500">
            <Spinner /> {message}
          </div>
        )}
      </div>
    </div>
  );
}

function Shell({ route }: { route: string }) {
  const { snapshot, loading, error, refresh } = useAccount();

  if (!snapshot) {
    return loading ? <Boot message="Connecting to your paper account…" /> : <Boot message="" error={error ?? 'Account unavailable.'} onRetry={() => void refresh()} />;
  }

  const page =
    route === 'markets' ? (
      <Markets />
    ) : route === 'trade' ? (
      <Trade />
    ) : route === 'portfolio' ? (
      <Portfolio />
    ) : route === 'orders' ? (
      <OpenOrders />
    ) : route === 'history' ? (
      <History />
    ) : route === 'watchlist' ? (
      <Watchlist />
    ) : route === 'settings' ? (
      <Settings />
    ) : (
      <Dashboard />
    );

  return (
    <MarketProvider symbols={snapshot.symbols}>
      <Layout route={route}>{page}</Layout>
    </MarketProvider>
  );
}

export default function App() {
  const [route, setRoute] = useState(currentRoute);
  const [signedIn, setSignedIn] = useState(() => (authEnabled ? Boolean(getToken()) : true));

  useEffect(() => {
    const onHash = () => setRoute(currentRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // One shared USD/INR rate for every rupee figure in the app.
  useEffect(() => {
    startFx();
  }, []);

  if (!signedIn) return <AuthScreen />;

  return (
    <ToastProvider>
      <AccountProvider>
        <Shell route={route} />
        {authEnabled ? (
          <button
            type="button"
            onClick={() => {
              signOut();
              setSignedIn(false);
            }}
            className="fixed bottom-20 right-3 z-40 rounded-md border border-ink-200 bg-white px-2 py-1 text-[10.5px] text-ink-400 lg:bottom-3"
            title={getEmail() ? `Signed in as ${getEmail()}` : 'Sign out'}
          >
            Sign out
          </button>
        ) : null}
      </AccountProvider>
    </ToastProvider>
  );
}
