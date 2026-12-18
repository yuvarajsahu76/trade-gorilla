import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadEnv } from './env.ts';
import { Store } from './db.ts';
import { TradingService, ApiError } from './service.ts';
import { LOCAL_USER, supabaseAuthConfig, verifySupabaseToken, type AuthContext } from './auth.ts';
import * as binance from './binance.ts';

loadEnv();

const PORT = Number(process.env.PORT ?? 8787);
const DB_PATH = process.env.TRADE_GORILLA_DB ?? './data/tradegorilla.db';
const TZ = process.env.APP_TZ ?? 'Asia/Kolkata';
const INITIAL_BALANCE = process.env.DEFAULT_INITIAL_BALANCE ?? '10000';
const FEE_BPS = Number(process.env.DEFAULT_FEE_BPS ?? 10);
const SLIPPAGE_BPS = Number(process.env.DEFAULT_SLIPPAGE_BPS ?? 0);

const authConfig = supabaseAuthConfig();
const authMode: 'local' | 'supabase' = authConfig ? 'supabase' : 'local';
const dbMode: 'local' | 'supabase' = process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY ? 'supabase' : 'local';

const store = new Store(DB_PATH);
const service = new TradingService(store, {
  initialBalance: INITIAL_BALANCE,
  feeBps: FEE_BPS,
  slippageBps: SLIPPAGE_BPS,
  tz: TZ,
  mode: dbMode,
  authMode,
  market: binance,
});

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

/** Optional Supabase session check. Local mode trusts the single local account. */
async function authMiddleware(req: Request, res: Response, next: NextFunction) {
  if (authMode === 'local') {
    req.auth = LOCAL_USER;
    next();
    return;
  }
  const header = req.header('authorization') ?? '';
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'Sign in to continue.', code: 'UNAUTHENTICATED' });
    return;
  }
  const ctx = await verifySupabaseToken(token);
  if (!ctx) {
    res.status(401).json({ error: 'Your session expired. Sign in again.', code: 'UNAUTHENTICATED' });
    return;
  }
  req.auth = ctx;
  next();
}

// Simple per-user order rate limit: protects Binance weight and the DB.
const orderTimestamps = new Map<string, number[]>();
function orderRateLimit(req: Request, res: Response, next: NextFunction) {
  const userId = req.auth?.userId ?? 'local-user';
  const now = Date.now();
  const recent = (orderTimestamps.get(userId) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= 30) {
    res.status(429).json({ error: 'Too many order submissions. Wait a moment and try again.', code: 'RATE_LIMITED' });
    return;
  }
  recent.push(now);
  orderTimestamps.set(userId, recent);
  next();
}

app.get('/api/health', async (_req, res) => {
  let symbols = 0;
  try {
    symbols = (await binance.getSymbols()).length;
  } catch {
    symbols = 0;
  }
  res.json({
    ok: binance.lastStatus.rest,
    binance: { rest: binance.lastStatus.rest, latencyMs: binance.lastStatus.latencyMs, lastError: binance.lastStatus.lastError },
    db: { ok: true, mode: dbMode },
    symbols,
    serverTime: Date.now(),
  });
});

app.use('/api', authMiddleware);

app.get('/api/bootstrap', async (req, res, next) => {
  try {
    res.json(await service.snapshot(req.auth!.userId));
  } catch (error) {
    next(error);
  }
});

app.get('/api/summary', async (req, res, next) => {
  try {
    res.json(await service.summary(req.auth!.userId));
  } catch (error) {
    next(error);
  }
});

app.get('/api/orders', (req, res, next) => {
  try {
    const status = String(req.query.status ?? 'all') === 'open' ? 'open' : 'all';
    res.json({ orders: service.listOrders(req.auth!.userId, status, Number(req.query.limit ?? 200) || 200) });
  } catch (error) {
    next(error);
  }
});

app.get('/api/executions', (req, res, next) => {
  try {
    res.json({ executions: service.listExecutions(req.auth!.userId, Number(req.query.limit ?? 200) || 200) });
  } catch (error) {
    next(error);
  }
});

app.get('/api/transactions', (req, res, next) => {
  try {
    res.json({ transactions: service.listTransactions(req.auth!.userId, Number(req.query.limit ?? 300) || 300) });
  } catch (error) {
    next(error);
  }
});

app.get('/api/symbols', async (_req, res, next) => {
  try {
    res.json({ symbols: await binance.getSymbols() });
  } catch (error) {
    next(error);
  }
});

/** REST ticker fallback for the market list when the browser cannot open the Binance WebSocket. */
app.get('/api/ticker', async (_req, res, next) => {
  try {
    const tickers = await binance.getTickers24h();
    res.json({ tickers: [...tickers.values()] });
  } catch (error) {
    next(error);
  }
});

app.post('/api/orders', orderRateLimit, async (req, res, next) => {
  try {
    const result = await service.placeOrder(req.auth!.userId, req.body ?? {});
    res.status(result.duplicate ? 200 : 201).json(result);
  } catch (error) {
    next(error);
  }
});

app.post('/api/orders/:id/cancel', async (req, res, next) => {
  try {
    res.json(await service.cancelOrder(req.auth!.userId, req.params.id));
  } catch (error) {
    next(error);
  }
});

app.post('/api/account/reset', async (req, res, next) => {
  try {
    res.json(await service.resetAccount(req.auth!.userId, req.body ?? {}));
  } catch (error) {
    next(error);
  }
});

app.patch('/api/settings', async (req, res, next) => {
  try {
    res.json(await service.updateSettings(req.auth!.userId, req.body ?? {}));
  } catch (error) {
    next(error);
  }
});

app.post('/api/watchlist', async (req, res, next) => {
  try {
    res.json(await service.addWatch(req.auth!.userId, String(req.body?.symbol ?? '')));
  } catch (error) {
    next(error);
  }
});

app.delete('/api/watchlist/:symbol', (req, res, next) => {
  try {
    res.json(service.removeWatch(req.auth!.userId, req.params.symbol));
  } catch (error) {
    next(error);
  }
});

/** Market-data proxies: used by the browser only when a direct Binance request is blocked. */
app.get('/api/market/klines', async (req, res, next) => {
  try {
    const { symbol, interval = '1m', limit = '500' } = req.query as Record<string, string>;
    if (!/^[A-Z0-9]{5,24}$/.test(symbol ?? '')) throw new ApiError(400, 'INVALID_SYMBOL', 'Invalid symbol.');
    const response = await fetch(
      `${process.env.BINANCE_REST_BASE ?? 'https://data-api.binance.vision'}/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${Math.min(Number(limit) || 500, 1000)}`,
    );
    if (!response.ok) throw new ApiError(502, 'UPSTREAM', `Binance responded ${response.status}.`);
    res.json(await response.json());
  } catch (error) {
    next(error);
  }
});

app.get('/api/market/depth', async (req, res, next) => {
  try {
    const { symbol, limit = '100' } = req.query as Record<string, string>;
    if (!/^[A-Z0-9]{5,24}$/.test(symbol ?? '')) throw new ApiError(400, 'INVALID_SYMBOL', 'Invalid symbol.');
    const response = await fetch(
      `${process.env.BINANCE_REST_BASE ?? 'https://data-api.binance.vision'}/api/v3/depth?symbol=${symbol}&limit=${Math.min(Number(limit) || 100, 500)}`,
    );
    if (!response.ok) throw new ApiError(502, 'UPSTREAM', `Binance responded ${response.status}.`);
    res.json(await response.json());
  } catch (error) {
    next(error);
  }
});

app.get('/api/market/trades', async (req, res, next) => {
  try {
    const { symbol, limit = '50' } = req.query as Record<string, string>;
    if (!/^[A-Z0-9]{5,24}$/.test(symbol ?? '')) throw new ApiError(400, 'INVALID_SYMBOL', 'Invalid symbol.');
    const response = await fetch(
      `${process.env.BINANCE_REST_BASE ?? 'https://data-api.binance.vision'}/api/v3/trades?symbol=${symbol}&limit=${Math.min(Number(limit) || 50, 500)}`,
    );
    if (!response.ok) throw new ApiError(502, 'UPSTREAM', `Binance responded ${response.status}.`);
    res.json(await response.json());
  } catch (error) {
    next(error);
  }
});

// Serve the built client in production.
const distDir = resolve(process.cwd(), 'dist');
if (existsSync(distDir)) {
  app.use(express.static(distDir, { index: false, maxAge: '1h' }));
  app.get(/^(?!\/api\/).*/, (_req, res) => {
    res.sendFile(resolve(distDir, 'index.html'));
  });
}

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof ApiError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return;
  }
  const message = error instanceof Error ? error.message : 'Unexpected server error.';
  console.error('[api]', message);
  res.status(500).json({ error: message, code: 'INTERNAL' });
});

// Background limit-order matcher: only touches orders whose limit is met by live book depth.
let matching = false;
setInterval(async () => {
  if (matching) return;
  matching = true;
  try {
    await service.matchOpenOrders();
  } catch (error) {
    console.error('[matcher]', error instanceof Error ? error.message : error);
  } finally {
    matching = false;
  }
}, 2500);

const server = app.listen(PORT, () => {
  console.log(`Trade Gorilla server on http://localhost:${PORT}  (db=${dbMode}, auth=${authMode}, tz=${TZ})`);
});

function shutdown() {
  server.close(() => {
    store.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

export { app, service, store };
