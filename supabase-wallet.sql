-- Fixturio wallet: balances and transactions (Nov 2026).
-- Amounts are kobo (500 = 5.00 Naira... i.e. N500 = 50000). The service role
-- writes through the credit_wallet / charge_wallet functions; end users never
-- touch these tables directly (RLS on, no anon/authenticated policies).
create table if not exists public.wallets (
  user_id uuid primary key references auth.users(id) on delete cascade,
  balance integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.wallet_txns (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('deposit','charge')),
  amount integer not null check (amount > 0),
  ref text not null unique,
  note text,
  created_at timestamptz not null default now()
);
create index if not exists wallet_txns_user_created_idx on public.wallet_txns (user_id, created_at desc);

-- Credit a deposit. Idempotent by ref: a reference already credited (by the
-- webhook or the verify endpoint racing each other) returns null and changes
-- nothing. Returns the new balance.
create or replace function public.credit_wallet(p_user uuid, p_amount integer, p_ref text, p_note text default null)
returns integer language plpgsql security definer set search_path = public as $$
declare v_new integer;
begin
  if p_user is null or p_amount is null or p_amount <= 0 or p_ref is null then return null; end if;
  insert into wallet_txns (user_id, kind, amount, ref, note)
    values (p_user, 'deposit', p_amount, left(p_ref, 120), left(p_note, 200))
    on conflict (ref) do nothing;
  if not found then return null; end if;
  insert into wallets (user_id, balance) values (p_user, 0) on conflict (user_id) do nothing;
  update wallets set balance = balance + p_amount, updated_at = now()
    where user_id = p_user returning balance into v_new;
  return v_new;
end $$;

-- Charge a paid use. Idempotent by ref. Refuses (and removes the txn row)
-- when the balance is too low, so no wallet can go negative.
create or replace function public.charge_wallet(p_user uuid, p_amount integer, p_ref text, p_note text default null)
returns integer language plpgsql security definer set search_path = public as $$
declare v_new integer;
begin
  if p_user is null or p_amount is null or p_amount <= 0 or p_ref is null then return null; end if;
  insert into wallet_txns (user_id, kind, amount, ref, note)
    values (p_user, 'charge', p_amount, left(p_ref, 120), left(p_note, 200))
    on conflict (ref) do nothing;
  if not found then return null; end if;
  update wallets set balance = balance - p_amount, updated_at = now()
    where user_id = p_user and balance >= p_amount
    returning balance into v_new;
  if v_new is null then
    delete from wallet_txns where ref = left(p_ref, 120) and user_id = p_user;
    return null;
  end if;
  return v_new;
end $$;

revoke all on function public.credit_wallet(uuid, integer, text, text) from public, anon, authenticated;
revoke all on function public.charge_wallet(uuid, integer, text, text) from public, anon, authenticated;
grant execute on function public.credit_wallet(uuid, integer, text, text) to service_role;
grant execute on function public.charge_wallet(uuid, integer, text, text) to service_role;

alter table public.wallets enable row level security;
alter table public.wallet_txns enable row level security;
