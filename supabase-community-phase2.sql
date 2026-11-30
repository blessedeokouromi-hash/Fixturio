-- Fixturio community redesign, phase 2 schema upgrade.
-- Run this once in the Supabase SQL editor. It EXTENDS the existing tables
-- (no data is touched or deleted) so posts can carry categories, titles,
-- bodies and match attachments, comments can be liked and threaded, and
-- members can follow each other. Safe to run twice.

-- 1) Posts gain general-discussion fields. kind stays 'slip' for every
--    existing post, so the slips board keeps working unchanged.
alter table public.community_posts add column if not exists kind text default 'slip';
alter table public.community_posts add column if not exists title text default '';
alter table public.community_posts add column if not exists body text default '';
alter table public.community_posts add column if not exists cat text default '';
alter table public.community_posts add column if not exists mj jsonb default null::jsonb;

-- 2) Comments gain likes and replies (parent = id of the comment being replied to).
alter table public.community_comments add column if not exists likes jsonb not null default '[]'::jsonb;
alter table public.community_comments add column if not exists parent text default '';
alter table public.community_comments add column if not exists edited boolean not null default false;

-- 3) Follows: who follows whom.
create table if not exists public.community_follows (
  follower uuid not null,
  followee uuid not null,
  created timestamptz not null default now(),
  primary key (follower, followee)
);

-- 4) Row level security: same pattern as phase 0. Anonymous visitors may
--    read; all writes go through the server with the service-role key.
alter table public.community_follows enable row level security;
grant select on public.community_follows to anon;

-- 5) Profiles: one optional bio row per member.
create table if not exists public.community_profiles (
  uid uuid primary key,
  bio text default '',
  created timestamptz not null default now()
);
alter table public.community_profiles enable row level security;
grant select on public.community_profiles to anon;

-- 6) Notifications: comment on your post, new follower.
create table if not exists public.community_notifs (
  id text primary key,
  uid uuid not null,
  type text not null,
  actor text default '',
  ref text default '',
  read boolean not null default false,
  created timestamptz not null default now()
);
create index if not exists community_notifs_uid_idx on public.community_notifs (uid);
alter table public.community_notifs enable row level security;
grant select on public.community_notifs to anon;
