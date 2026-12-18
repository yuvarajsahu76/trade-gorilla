/**
 * SQLite persistence for paper accounts (default local backend).
 *
 * Every balance-changing operation runs inside `tx()`, which uses BEGIN IMMEDIATE
 * so two concurrent order submissions cannot read the same balance and both pass
 * the affordability check. Financial values are stored as exact decimal TEXT and
 * only ever manipulated as scaled BigInt (see money.ts).
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

export interface AccountRow {
  id: string;
  user_id: string;
  initial_balance: string;
  usdt_free: string;
  usdt_locked: string;
  fee_bps: number;
  slippage_bps: number;
  day_start_date: string;
  day_start_equity: string;
  created_at: string;
  updated_at: string;
}

export interface HoldingRow {
  account_id: string;
  asset: string;
  symbol: string;
  quantity: string;
  locked_quantity: string;
  avg_cost: string;
  realized_pnl: string;
  updated_at: string;
}

export interface OrderRow {
  id: string;
  account_id: string;
  client_order_id: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  type: 'MARKET' | 'LIMIT';
  status: string;
  quantity: string;
  price: string | null;
  filled_quantity: string;
  avg_fill_price: string | null;
  quote_notional: string;
  fee_paid: string;
  locked_amount: string;
  locked_asset: string | null;
  reject_reason: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

export interface ExecutionRow {
  id: string;
  order_id: string;
  account_id: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  price: string;
  quantity: string;
  quote_notional: string;
  fee: string;
  fee_asset: string;
  seq: number;
  created_at: string;
}

export interface TransactionRow {
  id: string;
  account_id: string;
  type: string;
  asset: string;
  amount: string;
  balance_after: string;
  order_id: string | null;
  execution_id: string | null;
  note: string | null;
  created_at: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS profiles (
  id            TEXT PRIMARY KEY,
  email         TEXT,
  display_name  TEXT,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS paper_accounts (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  initial_balance   TEXT NOT NULL,
  usdt_free         TEXT NOT NULL,
  usdt_locked       TEXT NOT NULL,
  fee_bps           INTEGER NOT NULL,
  slippage_bps      INTEGER NOT NULL,
  day_start_date    TEXT NOT NULL,
  day_start_equity  TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS holdings (
  account_id       TEXT NOT NULL REFERENCES paper_accounts(id) ON DELETE CASCADE,
  asset            TEXT NOT NULL,
  symbol           TEXT NOT NULL,
  quantity         TEXT NOT NULL,
  locked_quantity  TEXT NOT NULL,
  avg_cost         TEXT NOT NULL,
  realized_pnl     TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  PRIMARY KEY (account_id, asset)
);

CREATE TABLE IF NOT EXISTS orders (
  id               TEXT PRIMARY KEY,
  account_id       TEXT NOT NULL REFERENCES paper_accounts(id) ON DELETE CASCADE,
  client_order_id  TEXT NOT NULL,
  symbol           TEXT NOT NULL,
  side             TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
  type             TEXT NOT NULL CHECK (type IN ('MARKET','LIMIT')),
  status           TEXT NOT NULL,
  quantity         TEXT NOT NULL,
  price            TEXT,
  filled_quantity  TEXT NOT NULL DEFAULT '0',
  avg_fill_price   TEXT,
  quote_notional   TEXT NOT NULL DEFAULT '0',
  fee_paid         TEXT NOT NULL DEFAULT '0',
  locked_amount    TEXT NOT NULL DEFAULT '0',
  locked_asset     TEXT,
  reject_reason    TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  closed_at        TEXT,
  UNIQUE (account_id, client_order_id)
);
CREATE INDEX IF NOT EXISTS idx_orders_account_status ON orders (account_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_open ON orders (status, symbol);

CREATE TABLE IF NOT EXISTS executions (
  id             TEXT PRIMARY KEY,
  order_id       TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  account_id     TEXT NOT NULL,
  symbol         TEXT NOT NULL,
  side           TEXT NOT NULL,
  price          TEXT NOT NULL,
  quantity       TEXT NOT NULL,
  quote_notional TEXT NOT NULL,
  fee            TEXT NOT NULL,
  fee_asset      TEXT NOT NULL,
  seq            INTEGER NOT NULL,
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_exec_account ON executions (account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS transactions (
  id            TEXT PRIMARY KEY,
  account_id    TEXT NOT NULL REFERENCES paper_accounts(id) ON DELETE CASCADE,
  type          TEXT NOT NULL,
  asset         TEXT NOT NULL,
  amount        TEXT NOT NULL,
  balance_after TEXT NOT NULL,
  order_id      TEXT,
  execution_id  TEXT,
  note          TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tx_account ON transactions (account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS watchlists (
  account_id TEXT NOT NULL REFERENCES paper_accounts(id) ON DELETE CASCADE,
  symbol     TEXT NOT NULL,
  sort       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (account_id, symbol)
);
`;

export const DEFAULT_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'ADAUSDT', 'DOGEUSDT'];

export class Store {
  readonly db: DatabaseSync;
  private txDepth = 0;

  constructor(path: string) {
    const file = resolve(path);
    mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec('PRAGMA synchronous = NORMAL');
    this.db.exec(SCHEMA);
  }

  close() {
    this.db.close();
  }

  /** Serialised write transaction. Re-entrant calls join the outer transaction. */
  tx<T>(fn: () => T): T {
    if (this.txDepth > 0) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.txDepth += 1;
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* ignore rollback failure, the original error is what matters */
      }
      throw error;
    } finally {
      this.txDepth -= 1;
    }
  }

  // ---- profiles & accounts -------------------------------------------------

  ensureProfile(userId: string, email: string | null = null): void {
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO profiles (id, email, display_name, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING')
      .run(userId, email, null, now);
  }

  ensureAccount(userId: string, opts: { initialBalance: string; feeBps: number; slippageBps: number; day: string }): AccountRow {
    this.ensureProfile(userId);
    const existing = this.accountByUser(userId);
    if (existing) return existing;
    const now = new Date().toISOString();
    const id = randomUUID();
    this.tx(() => {
      this.db
        .prepare(
          `INSERT INTO paper_accounts (id, user_id, initial_balance, usdt_free, usdt_locked, fee_bps, slippage_bps,
             day_start_date, day_start_equity, created_at, updated_at)
           VALUES (?, ?, ?, ?, '0', ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, userId, opts.initialBalance, opts.initialBalance, opts.feeBps, opts.slippageBps, opts.day, opts.initialBalance, now, now);
      for (const [index, symbol] of DEFAULT_SYMBOLS.entries()) {
        this.db
          .prepare('INSERT INTO watchlists (account_id, symbol, sort, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING')
          .run(id, symbol, index, now);
      }
      this.insertTransaction({
        accountId: id,
        type: 'RESET',
        asset: 'USDT',
        amount: opts.initialBalance,
        balanceAfter: opts.initialBalance,
        note: 'Initial simulated balance',
      });
    });
    return this.accountByUser(userId)!;
  }

  accountByUser(userId: string): AccountRow | null {
    return (this.db.prepare('SELECT * FROM paper_accounts WHERE user_id = ?').get(userId) as AccountRow | undefined) ?? null;
  }

  accountById(accountId: string): AccountRow {
    const row = this.db.prepare('SELECT * FROM paper_accounts WHERE id = ?').get(accountId) as AccountRow | undefined;
    if (!row) throw new Error(`account ${accountId} not found`);
    return row;
  }

  updateAccount(accountId: string, patch: Partial<Pick<AccountRow, 'usdt_free' | 'usdt_locked' | 'fee_bps' | 'slippage_bps' | 'day_start_date' | 'day_start_equity' | 'initial_balance'>>): void {
    const fields = Object.keys(patch);
    if (!fields.length) return;
    const assignments = fields.map((f) => `${f} = ?`).join(', ');
    const values = fields.map((f) => (patch as Record<string, string | number>)[f]);
    this.db.prepare(`UPDATE paper_accounts SET ${assignments}, updated_at = ? WHERE id = ?`).run(...values, new Date().toISOString(), accountId);
  }

  // ---- holdings ------------------------------------------------------------

  holding(accountId: string, asset: string): HoldingRow | null {
    return (
      (this.db.prepare('SELECT * FROM holdings WHERE account_id = ? AND asset = ?').get(accountId, asset) as HoldingRow | undefined) ??
      null
    );
  }

  holdings(accountId: string): HoldingRow[] {
    return this.db.prepare('SELECT * FROM holdings WHERE account_id = ? ORDER BY asset').all(accountId) as unknown as HoldingRow[];
  }

  upsertHolding(row: Omit<HoldingRow, 'updated_at'>): void {
    this.db
      .prepare(
        `INSERT INTO holdings (account_id, asset, symbol, quantity, locked_quantity, avg_cost, realized_pnl, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(account_id, asset) DO UPDATE SET
           symbol = excluded.symbol,
           quantity = excluded.quantity,
           locked_quantity = excluded.locked_quantity,
           avg_cost = excluded.avg_cost,
           realized_pnl = excluded.realized_pnl,
           updated_at = excluded.updated_at`,
      )
      .run(row.account_id, row.asset, row.symbol, row.quantity, row.locked_quantity, row.avg_cost, row.realized_pnl, new Date().toISOString());
  }

  // ---- orders --------------------------------------------------------------

  insertOrder(row: Omit<OrderRow, 'created_at' | 'updated_at'>): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO orders (id, account_id, client_order_id, symbol, side, type, status, quantity, price,
           filled_quantity, avg_fill_price, quote_notional, fee_paid, locked_amount, locked_asset, reject_reason,
           created_at, updated_at, closed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.account_id,
        row.client_order_id,
        row.symbol,
        row.side,
        row.type,
        row.status,
        row.quantity,
        row.price,
        row.filled_quantity,
        row.avg_fill_price,
        row.quote_notional,
        row.fee_paid,
        row.locked_amount,
        row.locked_asset,
        row.reject_reason,
        now,
        now,
        row.closed_at,
      );
  }

  updateOrder(id: string, patch: Partial<Pick<OrderRow, 'status' | 'filled_quantity' | 'avg_fill_price' | 'quote_notional' | 'fee_paid' | 'locked_amount' | 'reject_reason' | 'closed_at'>>): void {
    const fields = Object.keys(patch);
    if (!fields.length) return;
    const assignments = fields.map((f) => `${f} = ?`).join(', ');
    const values = fields.map((f) => (patch as Record<string, string | null>)[f]);
    this.db.prepare(`UPDATE orders SET ${assignments}, updated_at = ? WHERE id = ?`).run(...values, new Date().toISOString(), id);
  }

  orderById(accountId: string, orderId: string): OrderRow | null {
    return (
      (this.db.prepare('SELECT * FROM orders WHERE account_id = ? AND id = ?').get(accountId, orderId) as OrderRow | undefined) ?? null
    );
  }

  orderByIdAny(orderId: string): OrderRow | null {
    return (this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as OrderRow | undefined) ?? null;
  }

  orderByClientId(accountId: string, clientOrderId: string): OrderRow | null {
    return (
      (this.db
        .prepare('SELECT * FROM orders WHERE account_id = ? AND client_order_id = ?')
        .get(accountId, clientOrderId) as OrderRow | undefined) ?? null
    );
  }

  openOrders(accountId: string): OrderRow[] {
    return this.db
      .prepare("SELECT * FROM orders WHERE account_id = ? AND status IN ('NEW','PARTIALLY_FILLED') ORDER BY created_at DESC")
      .all(accountId) as unknown as OrderRow[];
  }

  allOpenOrders(): OrderRow[] {
    return this.db.prepare("SELECT * FROM orders WHERE status IN ('NEW','PARTIALLY_FILLED') ORDER BY created_at ASC").all() as unknown as OrderRow[];
  }

  orders(accountId: string, limit = 200): OrderRow[] {
    return this.db.prepare('SELECT * FROM orders WHERE account_id = ? ORDER BY created_at DESC LIMIT ?').all(accountId, limit) as unknown as OrderRow[];
  }

  // ---- executions & transactions ------------------------------------------

  insertExecution(row: Omit<ExecutionRow, 'created_at'>): void {
    this.db
      .prepare(
        `INSERT INTO executions (id, order_id, account_id, symbol, side, price, quantity, quote_notional, fee, fee_asset, seq, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.order_id,
        row.account_id,
        row.symbol,
        row.side,
        row.price,
        row.quantity,
        row.quote_notional,
        row.fee,
        row.fee_asset,
        row.seq,
        new Date().toISOString(),
      );
  }

  executions(accountId: string, limit = 100): ExecutionRow[] {
    return this.db
      .prepare('SELECT * FROM executions WHERE account_id = ? ORDER BY created_at DESC, seq DESC LIMIT ?')
      .all(accountId, limit) as unknown as ExecutionRow[];
  }

  executionsForOrder(orderId: string): ExecutionRow[] {
    return this.db.prepare('SELECT * FROM executions WHERE order_id = ? ORDER BY seq ASC').all(orderId) as unknown as ExecutionRow[];
  }

  nextExecutionSeq(orderId: string): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM executions WHERE order_id = ?').get(orderId) as unknown as { seq: number };
    return Number(row.seq) + 1;
  }

  insertTransaction(input: {
    accountId: string;
    type: string;
    asset: string;
    amount: string;
    balanceAfter: string;
    orderId?: string | null;
    executionId?: string | null;
    note?: string | null;
  }): void {
    this.db
      .prepare(
        `INSERT INTO transactions (id, account_id, type, asset, amount, balance_after, order_id, execution_id, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        input.accountId,
        input.type,
        input.asset,
        input.amount,
        input.balanceAfter,
        input.orderId ?? null,
        input.executionId ?? null,
        input.note ?? null,
        new Date().toISOString(),
      );
  }

  transactions(accountId: string, limit = 200): TransactionRow[] {
    return this.db
      .prepare('SELECT * FROM transactions WHERE account_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(accountId, limit) as unknown as TransactionRow[];
  }

  // ---- watchlist -----------------------------------------------------------

  watchlist(accountId: string): string[] {
    return (this.db.prepare('SELECT symbol FROM watchlists WHERE account_id = ? ORDER BY sort, created_at').all(accountId) as {
      symbol: string;
    }[]).map((r) => r.symbol);
  }

  addWatch(accountId: string, symbol: string): void {
    const count = (this.db.prepare('SELECT COUNT(*) AS n FROM watchlists WHERE account_id = ?').get(accountId) as unknown as { n: number }).n;
    this.db
      .prepare('INSERT INTO watchlists (account_id, symbol, sort, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING')
      .run(accountId, symbol, Number(count), new Date().toISOString());
  }

  removeWatch(accountId: string, symbol: string): void {
    this.db.prepare('DELETE FROM watchlists WHERE account_id = ? AND symbol = ?').run(accountId, symbol);
  }

  /** Wipe orders, fills, transactions and holdings, then re-fund the account. */
  resetAccount(accountId: string, opts: { initialBalance: string; feeBps: number; slippageBps: number; day: string }): void {
    this.tx(() => {
      this.db.prepare('DELETE FROM executions WHERE account_id = ?').run(accountId);
      this.db.prepare('DELETE FROM orders WHERE account_id = ?').run(accountId);
      this.db.prepare('DELETE FROM transactions WHERE account_id = ?').run(accountId);
      this.db.prepare('DELETE FROM holdings WHERE account_id = ?').run(accountId);
      this.db
        .prepare(
          `UPDATE paper_accounts SET initial_balance = ?, usdt_free = ?, usdt_locked = '0', fee_bps = ?, slippage_bps = ?,
             day_start_date = ?, day_start_equity = ?, updated_at = ? WHERE id = ?`,
        )
        .run(opts.initialBalance, opts.initialBalance, opts.feeBps, opts.slippageBps, opts.day, opts.initialBalance, new Date().toISOString(), accountId);
      this.insertTransaction({
        accountId,
        type: 'RESET',
        asset: 'USDT',
        amount: opts.initialBalance,
        balanceAfter: opts.initialBalance,
        note: 'Account reset to initial simulated balance',
      });
    });
  }
}
