-- Clinic Genie: The Game — online leaderboard
-- Run this once in your Supabase project: Dashboard → SQL Editor → New query → paste → Run.
-- Safe to run again: it only creates what's missing and replaces the two functions.
--
-- Security model: the public key in index.html can do exactly two things —
-- read the top scores and submit/update its own run's score. The table itself
-- is locked: nobody can read it directly, edit other people's rows or delete anything.

-- 1. The scores table ---------------------------------------------------------
create table if not exists public.leaderboard (
  id          bigint generated always as identity primary key,  -- public id shown to players
  run_id      uuid        not null unique,                       -- private: only the player's browser knows it
  name        text        not null check (char_length(name) between 1 and 20),
  score       bigint      not null check (score between 0 and 10000000000000),
  outcome     text        not null check (outcome in ('unicorn','score','retire','takeover','bankrupt','removed','ousted','delisted')),
  mode        text        not null default 'normal' check (mode in ('easy','normal')),
  ended_on    text        check (char_length(ended_on) <= 20),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists leaderboard_rank_idx on public.leaderboard (score desc, created_at asc);

-- Lock the table: row-level security on with no policies means direct access is denied.
alter table public.leaderboard enable row level security;
revoke all on public.leaderboard from anon, authenticated;

-- 2. Read the top scores -------------------------------------------------------
create or replace function public.get_leaderboard(p_limit int default 10)
returns table (id bigint, name text, score bigint, outcome text, mode text, ended_on text)
language sql
stable
security definer
set search_path = ''
as $$
  select l.id, l.name, l.score, l.outcome, l.mode, l.ended_on
  from public.leaderboard l
  order by l.score desc, l.created_at asc
  limit least(greatest(coalesce(p_limit, 10), 1), 50);
$$;

-- 3. Submit or update a score ---------------------------------------------------
-- The same run can submit again (the "Update my score" button). It keeps the
-- best score and its outcome, and always takes the latest name.
create or replace function public.submit_score(
  p_run uuid, p_name text, p_score bigint, p_outcome text, p_mode text, p_ended_on text
)
returns table (entry_id bigint, entry_name text, rank bigint, total bigint, best bigint)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_name text := left(regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g'), 20);
  v_row  public.leaderboard;
begin
  if p_run is null then raise exception 'Missing run id.'; end if;
  if v_name = '' then raise exception 'Type a name first.'; end if;

  insert into public.leaderboard as l (run_id, name, score, outcome, mode, ended_on)
  values (p_run, v_name, p_score, p_outcome, coalesce(p_mode, 'normal'), left(p_ended_on, 20))
  on conflict (run_id) do update set
    name       = excluded.name,
    score      = greatest(l.score, excluded.score),
    outcome    = case when excluded.score > l.score then excluded.outcome  else l.outcome  end,
    mode       = case when excluded.score > l.score then excluded.mode     else l.mode     end,
    ended_on   = case when excluded.score > l.score then excluded.ended_on else l.ended_on end,
    updated_at = now()
  returning l.* into v_row;

  return query
  select v_row.id,
         v_row.name,
         (select count(*) + 1 from public.leaderboard x
           where x.score > v_row.score
              or (x.score = v_row.score and x.created_at < v_row.created_at)),
         (select count(*) from public.leaderboard),
         v_row.score;
end;
$$;

-- 4. Only these two functions are callable with the public key ------------------
revoke all on function public.get_leaderboard(int) from public;
revoke all on function public.submit_score(uuid, text, bigint, text, text, text) from public;
grant execute on function public.get_leaderboard(int) to anon, authenticated;
grant execute on function public.submit_score(uuid, text, bigint, text, text, text) to anon, authenticated;
