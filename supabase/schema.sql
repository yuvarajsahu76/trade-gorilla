-- ============================================================================
-- Trade Gorilla - Supabase / PostgreSQL schema
--
-- Paper-trading simulator. Virtual funds only: no real orders, no custody,
-- no deposits or withdrawals.
--
-- Design notes
--   * All money and quantity columns are numeric(38,8). Never float.
--   * Every balance-changing operation is a SECURITY DEFINER function that
--     takes row locks (SELECT ... FOR UPDATE) and runs in one transaction, so
--     a client can never set a balance, a fill price or a fee directly.
--   * RLS lets a signed-in user read only their own rows. There are no
--     INSERT/UPDATE/DELETE policies: mutations must go through the RPCs.
--   * Order matching lives in the Trade Gorilla server (shared/engine.ts), which
--     computes fills from live Binance order-book depth and then calls
--     apply_fill() per fill. The database owns atomicity, not pricing.
--
-- Status: reviewed, but not executed against a live Supabase project in this
-- build. The shipped app runs on the bundled SQLite backend; see README.
-- ============================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- tables ----

create table if not exists public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  email        text,
  display_name text,
  created_at   timestamptz not null default now()
);

create table if not exists public.paper_accounts (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null unique references public.profiles (id) on delete cascade,
  initial_balance  numeric(38, 8) not null check (initial_balance > 0),
  usdt_free        numeric(38, 8) not null check (usdt_free >= 0),
  usdt_locked      numeric(38, 8) not null default 0 check (usdt_locked >= 0),
  fee_bps          integer not null default 10 check (fee_bps between 0 and 100),
  slippage_bps     integer not null default 0 check (slippage_bps between 0 and 200),
  day_start_date   date not null default ((now() at time zone 'Asia/Kolkata')::date),
  day_start_equity numeric(38, 8) not null default 10000,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create table if not exists public.holdings (
  id              uuid primary key default gen_random_uuid(),
  account_id      uuid not null references public.paper_accounts (id) on delete cascade,
  asset           text not null,
  symbol          text not null,
  quantity        numeric(38, 8) not null default 0 check (quantity >= 0),
  locked_quantity numeric(38, 8) not null default 0 check (locked_quantity >= 0),
  avg_cost        numeric(38, 8) not null default 0 check (avg_cost >= 0),
  realized_pnl    numeric(38, 8) not null default 0,
  updated_at      timestamptz not null default now(),
  unique (account_id, asset),
  check (locked_quantity <= quantity)
);

create table if not exists public.orders (
  id               uuid primary key default gen_random_uuid(),
  account_id       uuid not null references public.paper_accounts (id) on delete cascade,
  client_order_id  text not null,
  symbol           text not null,
  base_asset       text not null,
  quote_asset      text not null default 'USDT',
  side             text not null check (side in ('BUY', 'SELL')),
  type             text not null check (type in ('MARKET', 'LIMIT')),
  status           text not null default 'NEW'
                   check (status in ('NEW', 'PARTIALLY_FILLED', 'FILLED', 'CANCELED', 'EXPIRED', 'REJECTED')),
  quantity         numeric(38, 8) not null check (quantity > 0),
  price            numeric(38, 8) check (price is null or price > 0),
  filled_quantity  numeric(38, 8) not null default 0 check (filled_quantity >= 0),
  avg_fill_price   numeric(38, 8),
  quote_notional   numeric(38, 8) not null default 0,
  fee_paid         numeric(38, 8) not null default 0,
  locked_amount    numeric(38, 8) not null default 0,
  locked_asset     text,
  reject_reason    text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  closed_at        timestamptz,
  unique (account_id, client_order_id),
  check (filled_quantity <= quantity),
  check (type = 'LIMIT' or price is null)
);

create index if not exists orders_account_status_idx on public.orders (account_id, status);
create index if not exists orders_open_idx on public.orders (status, symbol);

create table if not exists public.executions (
  id             uuid primary key default gen_random_uuid(),
  order_id       uuid not null references public.orders (id) on delete cascade,
  account_id     uuid not null references public.paper_accounts (id) on delete cascade,
  symbol         text not null,
  side           text not null check (side in ('BUY', 'SELL')),
  price          numeric(38, 8) not null check (price > 0),
  quantity       numeric(38, 8) not null check (quantity > 0),
  quote_notional numeric(38, 8) not null,
  fee            numeric(38, 8) not null default 0 check (fee >= 0),
  fee_asset      text not null default 'USDT',
  seq            integer not null default 1,
  created_at     timestamptz not null default now(),
  unique (order_id, seq)
);

create index if not exists executions_account_idx on public.executions (account_id, created_at desc);

create table if not exists public.transactions (
  id            uuid primary key default gen_random_uuid(),
  account_id    uuid not null references public.paper_accounts (id) on delete cascade,
  type          text not null check (type in ('TRADE_BUY', 'TRADE_SELL', 'FEE', 'RESET')),
  asset         text not null,
  amount        numeric(38, 8) not null,
  balance_after numeric(38, 8) not null,
  order_id      uuid references public.orders (id) on delete set null,
  execution_id  uuid references public.executions (id) on delete set null,
  note          text,
  created_at    timestamptz not null default now()
);

create index if not exists transactions_account_idx on public.transactions (account_id, created_at desc);

create table if not exists public.watchlists (
  account_id uuid not null references public.paper_accounts (id) on delete cascade,
  symbol     text not null,
  sort       integer not null default 0,
  created_at timestamptz not null default now(),
  primary key (account_id, symbol)
);

-- ------------------------------------------------------------------ RLS ----

alter table public.profiles       enable row level security;
alter table public.paper_accounts enable row level security;
alter table public.holdings       enable row level security;
alter table public.orders         enable row level security;
alter table public.executions     enable row level security;
alter table public.transactions   enable row level security;
alter table public.watchlists     enable row level security;

drop policy if exists "profiles: read own" on public.profiles;
create policy "profiles: read own" on public.profiles
  for select using (id = auth.uid());

drop policy if exists "accounts: read own" on public.paper_accounts;
create policy "accounts: read own" on public.paper_accounts
  for select using (user_id = auth.uid());

drop policy if exists "holdings: read own" on public.holdings;
create policy "holdings: read own" on public.holdings
  for select using (exists (
    select 1 from public.paper_accounts a where a.id = holdings.account_id and a.user_id = auth.uid()
  ));

drop policy if exists "orders: read own" on public.orders;
create policy "orders: read own" on public.orders
  for select using (exists (
    select 1 from public.paper_accounts a where a.id = orders.account_id and a.user_id = auth.uid()
  ));

drop policy if exists "executions: read own" on public.executions;
create policy "executions: read own" on public.executions
  for select using (exists (
    select 1 from public.paper_accounts a where a.id = executions.account_id and a.user_id = auth.uid()
  ));

drop policy if exists "transactions: read own" on public.transactions;
create policy "transactions: read own" on public.transactions
  for select using (exists (
    select 1 from public.paper_accounts a where a.id = transactions.account_id and a.user_id = auth.uid()
  ));

drop policy if exists "watchlists: read own" on public.watchlists;
create policy "watchlists: read own" on public.watchlists
  for select using (exists (
    select 1 from public.paper_accounts a where a.id = watchlists.account_id and a.user_id = auth.uid()
  ));

-- ------------------------------------------------------------ functions ----

-- Create the signed-in user's profile and paper account (idempotent).
create or replace function public.ensure_account(
  p_initial_balance numeric default 10000,
  p_fee_bps integer default 10,
  p_slippage_bps integer default 0
) returns public.paper_accounts
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_account public.paper_accounts;
begin
  if v_user is null then
    raise exception 'UNAUTHENTICATED';
  end if;
  if p_initial_balance <= 0 then
    raise exception 'INVALID_BALANCE';
  end if;

  insert into public.profiles (id, email)
  select v_user, u.email from auth.users u where u.id = v_user
  on conflict (id) do nothing;

  select * into v_account from public.paper_accounts where user_id = v_user;
  if found then
    return v_account;
  end if;

  insert into public.paper_accounts (user_id, initial_balance, usdt_free, day_start_equity, fee_bps, slippage_bps)
  values (v_user, p_initial_balance, p_initial_balance, p_initial_balance, p_fee_bps, p_slippage_bps)
  returning * into v_account;

  insert into public.watchlists (account_id, symbol, sort)
  values (v_account.id, 'BTCUSDT', 0), (v_account.id, 'ETHUSDT', 1), (v_account.id, 'SOLUSDT', 2),
         (v_account.id, 'BNBUSDT', 3), (v_account.id, 'XRPUSDT', 4), (v_account.id, 'ADAUSDT', 5),
         (v_account.id, 'DOGEUSDT', 6)
  on conflict do nothing;

  insert into public.transactions (account_id, type, asset, amount, balance_after, note)
  values (v_account.id, 'RESET', 'USDT', p_initial_balance, p_initial_balance, 'Initial simulated balance');

  return v_account;
end;
$$;

-- Lock quote currency for a resting limit buy. Called right after the order row is inserted.
create or replace function public.reserve_limit_buy(
  p_order_id uuid,
  p_amount numeric
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders;
  v_account public.paper_accounts;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;
  if v_order.side <> 'BUY' or v_order.type <> 'LIMIT' then raise exception 'INVALID_ORDER'; end if;

  select * into v_account from public.paper_accounts where id = v_order.account_id for update;
  if v_account.usdt_free < p_amount then raise exception 'INSUFFICIENT_BALANCE'; end if;

  update public.paper_accounts
     set usdt_free = usdt_free - p_amount,
         usdt_locked = usdt_locked + p_amount,
         updated_at = now()
   where id = v_account.id;

  update public.orders
     set locked_amount = p_amount, locked_asset = 'USDT', updated_at = now()
   where id = v_order.id;
end;
$$;

-- Lock base currency for a resting limit sell.
create or replace function public.reserve_limit_sell(
  p_order_id uuid,
  p_amount numeric
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders;
  v_holding public.holdings;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;
  if v_order.side <> 'SELL' or v_order.type <> 'LIMIT' then raise exception 'INVALID_ORDER'; end if;

  select * into v_holding from public.holdings
   where account_id = v_order.account_id and asset = v_order.base_asset for update;
  if not found or (v_holding.quantity - v_holding.locked_quantity) < p_amount then
    raise exception 'INSUFFICIENT_HOLDINGS';
  end if;

  update public.holdings
     set locked_quantity = locked_quantity + p_amount, updated_at = now()
   where id = v_holding.id;

  update public.orders
     set locked_amount = p_amount, locked_asset = v_order.base_asset, updated_at = now()
   where id = v_order.id;
end;
$$;

-- Apply one simulated fill. The server has already priced it from live depth;
-- this function only moves money atomically and records the ledger.
create or replace function public.apply_fill(
  p_order_id uuid,
  p_price numeric,
  p_qty numeric,
  p_fee numeric
) returns public.executions
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders;
  v_account public.paper_accounts;
  v_holding public.holdings;
  v_notional numeric(38, 8) := round(p_price * p_qty, 8);
  v_cost numeric(38, 8) := round(p_price * p_qty, 8) + p_fee;
  v_filled numeric(38, 8);
  v_remaining numeric(38, 8);
  v_status text;
  v_desired_lock numeric(38, 8) := 0;
  v_new_qty numeric(38, 8);
  v_new_avg numeric(38, 8);
  v_realized numeric(38, 8) := 0;
  v_seq integer;
  v_exec public.executions;
  v_usdt_total numeric(38, 8);
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;
  if v_order.status not in ('NEW', 'PARTIALLY_FILLED') then raise exception 'ORDER_NOT_OPEN'; end if;
  if p_qty <= 0 then raise exception 'INVALID_QUANTITY'; end if;
  if p_price <= 0 then raise exception 'INVALID_PRICE'; end if;
  if p_fee < 0 then raise exception 'INVALID_FEE'; end if;
  if v_order.filled_quantity + p_qty > v_order.quantity then raise exception 'OVERFILL'; end if;
  if v_order.type = 'LIMIT' and v_order.side = 'BUY' and p_price > v_order.price then raise exception 'PRICE_ABOVE_LIMIT'; end if;
  if v_order.type = 'LIMIT' and v_order.side = 'SELL' and p_price < v_order.price then raise exception 'PRICE_BELOW_LIMIT'; end if;

  select * into v_account from public.paper_accounts where id = v_order.account_id for update;

  if v_order.side = 'BUY' then
    if v_order.type = 'LIMIT' then
      if v_account.usdt_locked < v_cost then raise exception 'INSUFFICIENT_LOCKED'; end if;
      update public.paper_accounts set usdt_locked = usdt_locked - v_cost, updated_at = now()
       where id = v_account.id;
    else
      if v_account.usdt_free < v_cost then raise exception 'INSUFFICIENT_BALANCE'; end if;
      update public.paper_accounts set usdt_free = usdt_free - v_cost, updated_at = now()
       where id = v_account.id;
    end if;

    select * into v_holding from public.holdings
     where account_id = v_order.account_id and asset = v_order.base_asset for update;
    if not found then
      insert into public.holdings (account_id, asset, symbol, quantity, locked_quantity, avg_cost, realized_pnl)
      values (v_order.account_id, v_order.base_asset, v_order.symbol, p_qty, 0, round(v_cost / p_qty, 8), 0);
    else
      v_new_qty := v_holding.quantity + p_qty;
      v_new_avg := round((v_holding.quantity * v_holding.avg_cost + v_cost) / v_new_qty, 8);
      update public.holdings
         set quantity = v_new_qty, avg_cost = v_new_avg, updated_at = now()
       where id = v_holding.id;
    end if;
  else
    select * into v_holding from public.holdings
     where account_id = v_order.account_id and asset = v_order.base_asset for update;
    if not found or v_holding.quantity < p_qty then raise exception 'INSUFFICIENT_HOLDINGS'; end if;

    v_realized := round(v_notional - p_fee - v_holding.avg_cost * p_qty, 8);
    v_new_qty := v_holding.quantity - p_qty;

    update public.holdings
       set quantity = v_new_qty,
           locked_quantity = greatest(
             v_holding.locked_quantity - case when v_order.type = 'LIMIT' then p_qty else 0 end, 0),
           avg_cost = case when v_new_qty = 0 then 0 else v_holding.avg_cost end,
           realized_pnl = v_holding.realized_pnl + v_realized,
           updated_at = now()
     where id = v_holding.id;

    update public.paper_accounts
       set usdt_free = usdt_free + (v_notional - p_fee), updated_at = now()
     where id = v_order.account_id;
  end if;

  v_filled := v_order.filled_quantity + p_qty;
  v_remaining := v_order.quantity - v_filled;
  v_status := case when v_remaining = 0 then 'FILLED' else 'PARTIALLY_FILLED' end;

  -- Keep the reservation in step with what is left of the order, and release
  -- any surplus (better fill price, fee rounding) back to the free balance.
  if v_order.type = 'LIMIT' and v_order.side = 'BUY' then
    if v_remaining = 0 then
      v_desired_lock := 0;
    else
      v_desired_lock := round(v_remaining * v_order.price, 8);
      v_desired_lock := v_desired_lock + ceil(v_desired_lock * v_account.fee_bps / 10000);
    end if;

    select * into v_account from public.paper_accounts where id = v_order.account_id for update;
    if v_account.usdt_locked > v_desired_lock then
      update public.paper_accounts
         set usdt_free = usdt_free + (usdt_locked - v_desired_lock),
             usdt_locked = v_desired_lock,
             updated_at = now()
       where id = v_account.id;
    elsif v_account.usdt_locked < v_desired_lock then
      update public.paper_accounts
         set usdt_free = greatest(usdt_free - (v_desired_lock - usdt_locked), 0),
             usdt_locked = least(usdt_locked + (v_desired_lock - usdt_locked), usdt_locked + usdt_free),
             updated_at = now()
       where id = v_account.id;
    end if;
  elsif v_order.type = 'LIMIT' and v_order.side = 'SELL' and v_remaining = 0 then
    update public.holdings set locked_quantity = 0, updated_at = now()
     where account_id = v_order.account_id and asset = v_order.base_asset;
    v_desired_lock := 0;
  elsif v_order.type = 'LIMIT' and v_order.side = 'SELL' then
    v_desired_lock := v_remaining;
  end if;

  select coalesce(max(seq), 0) + 1 into v_seq from public.executions where order_id = v_order.id;

  insert into public.executions (order_id, account_id, symbol, side, price, quantity, quote_notional, fee, fee_asset, seq)
  values (v_order.id, v_order.account_id, v_order.symbol, v_order.side, p_price, p_qty, v_notional, p_fee, 'USDT', v_seq)
  returning * into v_exec;

  update public.orders
     set status = v_status,
         filled_quantity = v_filled,
         avg_fill_price = round((v_order.quote_notional + v_notional) / v_filled, 8),
         quote_notional = v_order.quote_notional + v_notional,
         fee_paid = v_order.fee_paid + p_fee,
         locked_amount = v_desired_lock,
         closed_at = case when v_remaining = 0 then now() else null end,
         updated_at = now()
   where id = v_order.id;

  select usdt_free + usdt_locked into v_usdt_total from public.paper_accounts where id = v_order.account_id;

  insert into public.transactions (account_id, type, asset, amount, balance_after, order_id, execution_id, note)
  values (
    v_order.account_id,
    case when v_order.side = 'BUY' then 'TRADE_BUY' else 'TRADE_SELL' end,
    'USDT',
    case when v_order.side = 'BUY' then -v_notional else v_notional end,
    v_usdt_total,
    v_order.id,
    v_exec.id,
    format('%s %s %s @ %s', case when v_order.side = 'BUY' then 'Bought' else 'Sold' end,
           trim(to_char(p_qty, 'FM999999990.########')), v_order.base_asset, trim(to_char(p_price, 'FM999999990.########')))
  );

  if p_fee > 0 then
    insert into public.transactions (account_id, type, asset, amount, balance_after, order_id, execution_id, note)
    values (v_order.account_id, 'FEE', 'USDT', -p_fee, v_usdt_total, v_order.id, v_exec.id,
            format('Simulated fee %s%% on %s USDT', trim(to_char(v_account.fee_bps / 100.0, 'FM999990.00')),
                   trim(to_char(v_notional, 'FM999999990.00'))));
  end if;

  insert into public.transactions (account_id, type, asset, amount, balance_after, order_id, execution_id, note)
  select v_order.account_id,
         case when v_order.side = 'BUY' then 'TRADE_BUY' else 'TRADE_SELL' end,
         v_order.base_asset,
         case when v_order.side = 'BUY' then p_qty else -p_qty end,
         h.quantity,
         v_order.id,
         v_exec.id,
         format('%s %s %s', case when v_order.side = 'BUY' then 'Bought' else 'Sold' end,
                trim(to_char(p_qty, 'FM999999990.########')), v_order.base_asset)
    from public.holdings h
   where h.account_id = v_order.account_id and h.asset = v_order.base_asset;

  return v_exec;
end;
$$;

-- Cancel a resting order and release exactly its reservation.
create or replace function public.cancel_order(p_order_id uuid) returns public.orders
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders;
  v_account public.paper_accounts;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;
  if v_order.status not in ('NEW', 'PARTIALLY_FILLED') then raise exception 'ORDER_NOT_OPEN'; end if;

  if v_order.locked_asset = 'USDT' and v_order.locked_amount > 0 then
    select * into v_account from public.paper_accounts where id = v_order.account_id for update;
    update public.paper_accounts
       set usdt_free = usdt_free + least(v_order.locked_amount, usdt_locked),
           usdt_locked = greatest(usdt_locked - v_order.locked_amount, 0),
           updated_at = now()
     where id = v_account.id;
  elsif v_order.locked_asset is not null and v_order.locked_amount > 0 then
    update public.holdings
       set locked_quantity = greatest(locked_quantity - v_order.locked_amount, 0), updated_at = now()
     where account_id = v_order.account_id and asset = v_order.locked_asset;
  end if;

  update public.orders
     set status = 'CANCELED', locked_amount = 0, closed_at = now(), updated_at = now()
   where id = v_order.id
   returning * into v_order;

  return v_order;
end;
$$;

-- Wipe the account back to a fresh virtual balance.
create or replace function public.reset_account(
  p_initial_balance numeric default 10000,
  p_fee_bps integer default 10,
  p_slippage_bps integer default 0
) returns public.paper_accounts
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account public.paper_accounts;
begin
  select * into v_account from public.paper_accounts where user_id = auth.uid() for update;
  if not found then raise exception 'ACCOUNT_NOT_FOUND'; end if;
  if p_initial_balance < 100 or p_initial_balance > 10000000 then raise exception 'INVALID_BALANCE'; end if;
  if p_fee_bps < 0 or p_fee_bps > 100 then raise exception 'INVALID_FEE'; end if;
  if p_slippage_bps < 0 or p_slippage_bps > 200 then raise exception 'INVALID_SLIPPAGE'; end if;

  delete from public.executions where account_id = v_account.id;
  delete from public.transactions where account_id = v_account.id;
  delete from public.orders where account_id = v_account.id;
  delete from public.holdings where account_id = v_account.id;

  update public.paper_accounts
     set initial_balance = p_initial_balance,
         usdt_free = p_initial_balance,
         usdt_locked = 0,
         fee_bps = p_fee_bps,
         slippage_bps = p_slippage_bps,
         day_start_date = (now() at time zone 'Asia/Kolkata')::date,
         day_start_equity = p_initial_balance,
         updated_at = now()
   where id = v_account.id
   returning * into v_account;

  insert into public.transactions (account_id, type, asset, amount, balance_after, note)
  values (v_account.id, 'RESET', 'USDT', p_initial_balance, p_initial_balance, 'Account reset to initial simulated balance');

  return v_account;
end;
$$;

create or replace function public.update_settings(p_fee_bps integer, p_slippage_bps integer)
returns public.paper_accounts
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account public.paper_accounts;
begin
  if p_fee_bps < 0 or p_fee_bps > 100 then raise exception 'INVALID_FEE'; end if;
  if p_slippage_bps < 0 or p_slippage_bps > 200 then raise exception 'INVALID_SLIPPAGE'; end if;

  update public.paper_accounts
     set fee_bps = p_fee_bps, slippage_bps = p_slippage_bps, updated_at = now()
   where user_id = auth.uid()
   returning * into v_account;

  if not found then raise exception 'ACCOUNT_NOT_FOUND'; end if;
  return v_account;
end;
$$;

-- Watchlist helpers (small, but still server-side so RLS stays read-only for clients).
create or replace function public.watch_add(p_symbol text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_account_id uuid;
begin
  select id into v_account_id from public.paper_accounts where user_id = auth.uid();
  if v_account_id is null then raise exception 'ACCOUNT_NOT_FOUND'; end if;
  if (select count(*) from public.watchlists where account_id = v_account_id) >= 40 then
    raise exception 'WATCHLIST_FULL';
  end if;
  insert into public.watchlists (account_id, symbol, sort)
  values (v_account_id, upper(p_symbol), (select count(*) from public.watchlists where account_id = v_account_id))
  on conflict do nothing;
end;
$$;

create or replace function public.watch_remove(p_symbol text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_account_id uuid;
begin
  select id into v_account_id from public.paper_accounts where user_id = auth.uid();
  if v_account_id is null then raise exception 'ACCOUNT_NOT_FOUND'; end if;
  delete from public.watchlists where account_id = v_account_id and symbol = upper(p_symbol);
end;
$$;

-- Only the server (service role) and the signed-in user may call these.
revoke all on function public.ensure_account(numeric, integer, integer) from public;
revoke all on function public.reserve_limit_buy(uuid, numeric) from public;
revoke all on function public.reserve_limit_sell(uuid, numeric) from public;
revoke all on function public.apply_fill(uuid, numeric, numeric, numeric) from public;
revoke all on function public.cancel_order(uuid) from public;
revoke all on function public.reset_account(numeric, integer, integer) from public;
revoke all on function public.update_settings(integer, integer) from public;
revoke all on function public.watch_add(text) from public;
revoke all on function public.watch_remove(text) from public;

grant execute on function public.ensure_account(numeric, integer, integer) to authenticated;
grant execute on function public.reset_account(numeric, integer, integer) to authenticated;
grant execute on function public.update_settings(integer, integer) to authenticated;
grant execute on function public.watch_add(text) to authenticated;
grant execute on function public.watch_remove(text) to authenticated;
grant execute on function public.cancel_order(uuid) to authenticated;

-- Matching functions are server-only: call them with the service-role key.
grant execute on function public.reserve_limit_buy(uuid, numeric) to service_role;
grant execute on function public.reserve_limit_sell(uuid, numeric) to service_role;
grant execute on function public.apply_fill(uuid, numeric, numeric, numeric) to service_role;

-- ------------------------------------------------------------------ seed ----

-- Default USDT spot pairs for a brand-new watchlist are inserted by ensure_account().
