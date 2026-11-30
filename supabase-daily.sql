-- Fixturio daily free-use counter (Nov 2026).
-- One row per user per day per paid action kind. The site promises
-- "1 free one each day"; this table is how the server counts it.
-- Prices live in api/pay.js (kobo).
create table if not exists public.daily_free (
  user_id uuid not null,
  day date not null default current_date,
  kind text not null,
  n integer not null default 0,
  primary key (user_id, day, kind)
);
alter table public.daily_free enable row level security;
revoke all on public.daily_free from public, anon, authenticated;
grant all on public.daily_free to service_role;

-- Count one more use of a kind for a user today. Returns the new count.
create or replace function public.bump_daily_free(p_user uuid, p_kind text)
returns integer language plpgsql security definer set search_path = public as $$
declare v int;
begin
  if p_user is null or p_kind is null then return null; end if;
  insert into daily_free (user_id, day, kind, n) values (p_user, current_date, p_kind, 1)
    on conflict (user_id, day, kind) do update set n = daily_free.n + 1
    returning n into v;
  return v;
end $$;
revoke all on function public.bump_daily_free(uuid, text) from public, anon, authenticated;
grant execute on function public.bump_daily_free(uuid, text) to service_role;
