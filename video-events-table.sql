create table if not exists public.video_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  video_id text not null,
  action text not null,
  user_id uuid null
);
alter table public.video_events enable row level security;
create policy "anon insert video events" on public.video_events for insert to anon, authenticated with check (true);
create policy "public read video events" on public.video_events for select using (true);
create index if not exists video_events_video_idx on public.video_events(video_id);
