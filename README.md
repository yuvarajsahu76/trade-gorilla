# Trade Gorilla

A crypto **spot paper-trading simulator**. Virtual funds only: it never places a real order, never
touches a real balance, and never invents a price.

- Live market data from Binance's public, market-data-only endpoints (`data-api.binance.vision`,
  `wss://data-stream.binance.vision`). No API key, no account, no trading permission.
- Simulated execution against **real order-book depth**, with configurable fees, adverse slippage,
  partial fills, fund reservations, cancellations and an auditable transaction ledger.
- Premium white interface: dashboard, markets, trading terminal with TradingView Lightweight Charts,
  portfolio, open orders, history, watchlist, settings. Responsive down to a 390px phone.

![Dashboard](docs/img/dashboard.png)

---

## Quick start

Requires **Node.js 22.5+** (the server uses the built-in `node:sqlite`).

```bash
npm install
npm run dev          # API on :8787, Vite client on :5173
# open http://localhost:5173
```

Production-style run (one process serves the built client and the API):

```bash
npm run build
npm start            # http://localhost:8787
```

First boot creates `data/tradegorilla.db` with a single local paper account holding
**10,000 virtual USDT**. No sign-in is needed in this mode.

### Rupees on screen

Every money figure in the UI is shown in rupees with Indian digit grouping
(`₹9,23,904.91`). The account itself is still denominated in USDT, because that is
what the Binance pairs trade against: prices, balances, fills and fees are stored
and computed in USDT, then multiplied by a live USD/INR rate for display only.
The rate comes from a public endpoint (`open.er-api.com`, falling back to
`cdn.jsdelivr.net/.../currency-api`), is cached in `localStorage` for reloads and
refreshed every five minutes. If no rate can be fetched and none was ever cached,
the UI falls back to showing USDT and says so in the header instead of inventing a
rate. The rate and its timestamp are listed on the Settings screen.

To open it on a phone on the same Wi-Fi, use the machine's LAN address, e.g.
`http://192.168.1.20:8787` after `npm start`.

### Environment variables

Copy `.env.example` to `.env` (all optional):

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8787` | API + built client port (Render sets this itself) |
| `TRADE_GORILLA_DB` | `./data/tradegorilla.db` | SQLite file for the paper account |
| `APP_TZ` | `Asia/Kolkata` | Timezone for the daily P&L boundary and timestamps |
| `DEFAULT_INITIAL_BALANCE` | `10000` | Virtual starting balance for new accounts |
| `DEFAULT_FEE_BPS` | `10` | Simulated fee, 10 bps = 0.10% |
| `DEFAULT_SLIPPAGE_BPS` | `0` | Extra adverse slippage on top of real book depth |
| `BINANCE_REST_BASE` / `BINANCE_WS_BASE` | Binance public endpoints | Override only if you proxy Binance |
| `SUPABASE_URL` + `SUPABASE_ANON_KEY` | unset | Enables Supabase Auth token verification |
| `VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY` | unset | Shows the client sign-in screen |

---

## How simulated execution works

Every order is validated and executed **on the server** (`server/service.ts`); the browser can never
set a balance, a price or a fee.

1. **Validation.** The pair must exist in Binance `exchangeInfo` as a `TRADING` USDT spot pair.
   Quantity must be positive, a multiple of `stepSize`, between `minQty` and `maxQty`, and the order
   value must clear `minNotional`. Limit prices must sit on `tickSize`.
2. **Pricing.** The server pulls a live 100-level depth snapshot and walks it: a buy consumes asks
   cheapest-first, a sell consumes bids highest-first. The average price is the real book VWAP, not a
   reference price. Optional `slippage_bps` is applied per level, adverse to the trader. A limit order
   only takes levels at or better than its limit price.
3. **Fees.** `fee = ceil(notional × fee_bps / 10000)` per fill, rounded up at the 8th decimal.
   Default 0.10%. Fees fold into the position's cost basis, so realised P&L is net of everything paid.
4. **Funds.** Market buys must be affordable in full or they are rejected. Limit buys reserve
   `quantity × limit price + fee`; limit sells reserve the base asset. Reservations are released
   exactly when an order fills completely or is cancelled.
5. **Partial fills.** A market order that cannot be fully filled takes what the book offers and the
   remainder expires, never resting. A limit order that partially fills stays open with the rest
   reserved and is re-matched every 2.5s against fresh depth.
6. **Idempotency.** Every submission carries a `clientOrderId`; a unique constraint means a retried or
   double-clicked submission returns the original order instead of filling twice.
7. **Atomicity.** Balance checks and writes happen inside one `BEGIN IMMEDIATE` transaction, so two
   concurrent orders cannot spend the same funds.
8. **Arithmetic.** Money and quantities are 8-decimal fixed-point `BigInt` (`shared/money.ts`). No
   `Number` ever touches a balance, a fill, a fee or a P&L figure.

Portfolio maths: `equity = free USDT + reserved USDT + Σ(quantity × mark)`;
`unrealized = Σ(quantity × (mark − avg cost))`; `realized` accumulates on each sell;
`today's P&L = equity − equity at the start of the local day`. If a mark price is unavailable the
holding is valued at cost basis and flagged, never at a fabricated price.

## Market data and honest connection status

The browser talks to Binance directly:

- REST `data-api.binance.vision`: `/api/v3/klines`, `/api/v3/depth`, `/api/v3/trades`.
- WebSocket `wss://data-stream.binance.vision/ws`, subscribed to `<symbol>@ticker`, `<symbol>@trade`,
  `<symbol>@kline_<tf>`, `<symbol>@depth20@100ms` and `!miniTicker@arr` (the market list; Binance
  sends it in ~90-symbol chunks, so chunks are merged).

The header badge comes from real socket state and message age, never assumed:

| Badge | Condition | Behaviour |
| --- | --- | --- |
| **LIVE** | socket open, data < 5s old | live prices and candles |
| **DELAYED** | data 5–30s old, or the socket is blocked and prices are relayed via `/api/ticker` (~8s) | banner explains which |
| **OFFLINE** | no data for 30s+ | last known values stay visible, nothing is invented, trading is disabled |

Silence on an open socket triggers a reconnect with exponential backoff (1s → 20s, jittered).
Server-side execution always uses its own fresh depth snapshot, so a stale browser feed can never
produce a stale fill.

---

## Tests

```bash
npm test                     # 35 unit tests: money, engine, service, P&L, reservations
npm run typecheck            # strict TypeScript across client + server

# with a server running on :8787
node scripts/api-tests.mjs   # end-to-end against real Binance data (29 checks)
node scripts/qa.mjs          # browser QA: WS loss/recovery, validation, UI order, screenshots (12 checks)
node scripts/seed.mjs        # places a few real simulated orders so the UI has data
```

Covered: fee maths, VWAP walking, slippage, tick/step/min-notional validation, insufficient balance,
insufficient holdings, duplicate submission, concurrent spend, limit reservations and releases,
partial fills, cancellation, market-order expiry, P&L against hand-computed cases, unpriced holdings,
reset, WebSocket disconnection and recovery, and the offline banner.

## Deploying

### GitHub Pages (browser-only build, no server, no account beyond GitHub)

The same app also builds as pure static files with the execution engine running in the browser
(`VITE_STATIC_MODE=true`). State is kept in IndexedDB, market data comes straight from Binance, and
`shared/engine` guarantees the same fees, slippage, reservations and P&L as the server build.

```bash
npm run build:pages     # static build copied into docs/
```

Pages serves the branch folder `docs/` directly, so there is no Actions workflow to enable and no
extra token scope to grant: commit `docs/`, set Settings -> Pages -> Source to "Deploy from a branch"
(main / docs), and the site appears at `https://<user>.github.io/trade-gorilla/`.

Differences from the server build, all intentional: the account lives in this browser only (clearing
site data resets it), there is no shared multi-device account, and when the Binance WebSocket is
blocked the badge goes to OFFLINE instead of a server-relayed DELAYED, because there is no server to
relay through.

### Render (server build, one click, free tier)

`render.yaml` is a Blueprint for a free Node web service.

1. Push this repo to GitHub (private is fine).
2. render.com → **New +** → **Blueprint** → select this repo → **Apply**.
3. Render builds (`npm ci && npm run build`) and starts (`npm start`) it, then gives you a
   `https://trade-gorilla-xxxx.onrender.com` URL that works on a phone.

Two free-tier facts worth knowing: the instance sleeps after ~15 minutes of inactivity (the first
request afterwards takes a few seconds), and its filesystem is ephemeral, so the paper account resets
when it restarts. For a persistent account, use a paid instance and uncomment the disk and
`TRADE_GORILLA_DB` lines in `render.yaml`.

Railway/Fly work the same way: build `npm ci && npm run build`, start `npm start`, Node 22.5+, and a
volume mounted at the path in `TRADE_GORILLA_DB` if you want persistence.

## Layout

```
server/            Express API + simulated execution (SQLite)
  binance.ts         market data: exchangeInfo cache, depth, prices, tickers
  db.ts              SQLite schema, transactions, ledger queries
  service.ts         order validation, execution, reservations, portfolio maths
  auth.ts            optional Supabase Auth token verification
  index.ts           routes, rate limit, limit-order matcher, static serving
src/               React + TypeScript + Tailwind client
  lib/market.ts      WebSocket manager: streams, reconnect, staleness, REST relay fallback
  components/        Chart (Lightweight Charts v5), OrderPanel, OrderBook, TradesFeed, UI kit
  pages/             Dashboard, Markets, Trade, Portfolio, OpenOrders, History, Watchlist, Settings
shared/            types + money + engine used by both sides
supabase/schema.sql  Postgres schema, RLS policies and server-side RPCs
scripts/           seed, API tests, browser QA + screenshots, GitHub publish helper
render.yaml        one-click free Node web service
```

## Supabase / Postgres

`supabase/schema.sql` contains the full schema: `profiles`, `paper_accounts`, `holdings`, `orders`,
`executions`, `transactions`, `watchlists`, foreign keys, checks, indexes, row-level security (each
user reads only their own rows) and `SECURITY DEFINER` functions (`ensure_account`,
`reserve_limit_buy`, `reserve_limit_sell`, `apply_fill`, `cancel_order`, `reset_account`,
`update_settings`) that perform every balance change with row locks.

**Current state:** this build runs on the bundled SQLite backend. Supabase Auth is implemented end to
end (set the four `SUPABASE_*` variables and the API requires a verified bearer token). The Postgres
persistence adapter that would replace SQLite is **not** implemented, and none of the SQL has been run
against a live project yet: treat `schema.sql` as a reviewed migration, not a tested one.

## Known limits

- One paper account per instance in local mode (multi-user needs Supabase Auth + the Postgres adapter).
- SQLite is single-process; run one server instance per database file.
- Limit orders are GTC only (no IOC/FOK, no stop orders), matching the requested scope.
- Simulated fills cannot model real latency, queue position, maker/taker tiers or funding.
- No deposits, withdrawals, futures, margin, leverage or liquidation, by design.

## Disclaimer

Trade Gorilla is an educational simulator. All balances, orders and fills are virtual; no real funds
are involved and no orders are sent to any exchange. Market data is provided by Binance public
endpoints. Nothing here is financial advice.
