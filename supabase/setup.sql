-- =============================================================================
-- GitHub Discussions Sync — Supabase Setup
-- Run this in: Supabase Dashboard > SQL Editor
-- =============================================================================

-- discussions table: stores synced GitHub Discussion data
create table if not exists public.discussions (
  -- GitHub's global node ID (stable across renames/transfers)
  id                text primary key,

  -- GitHub numeric discussion number (repo-scoped, human-readable)
  discussion_number bigint not null,

  -- Core content
  title             text not null,
  body              text,
  body_html         text,

  -- Author
  author_login      text not null,
  author_avatar_url text,

  -- Category
  category_name     text not null,
  category_slug     text not null,

  -- Labels as JSONB array of {name, color} objects
  labels            jsonb not null default '[]'::jsonb,

  -- State: open / closed
  state             text not null default 'open',
  is_answered       boolean not null default false,

  -- URL back to the discussion on GitHub
  html_url          text not null,

  -- GitHub timestamps
  gh_created_at     timestamptz not null,
  gh_updated_at     timestamptz not null,

  -- Local bookkeeping
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  -- Soft-delete flag (webhook "deleted" events set this instead of removing the row)
  deleted_at        timestamptz
);

-- Index for filtering by category (primary read pattern)
create index if not exists idx_discussions_category
  on public.discussions (category_name);

-- Index for filtering by state
create index if not exists idx_discussions_state
  on public.discussions (state);

-- Auto-update updated_at on every row change
create or replace function public.handle_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

create trigger on_discussions_updated
  before update on public.discussions
  for each row
  execute function public.handle_updated_at();

-- Row Level Security: public read, no public write.
-- The edge function uses the service_role key which bypasses RLS.
alter table public.discussions enable row level security;

create policy "Allow public read access"
  on public.discussions for select
  using (true);
