// Clinic Genie: The Game: online leaderboard (Vercel Function + Neon Postgres).
// GET  /api/leaderboard?limit=10   top scores
// POST /api/leaderboard            submit or update this run's score
// The connection string stays on the server (Vercel env var from the Neon integration).
import { neon } from '@neondatabase/serverless';

const DB_URL = process.env.CG_GAME_STORAGE_DATABASE_URL || process.env.DATABASE_URL;
const sql = DB_URL ? neon(DB_URL) : null;

const OUTCOMES = new Set(['unicorn', 'score', 'retire', 'takeover', 'bankrupt', 'removed', 'ousted', 'delisted']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SCORE = 10_000_000_000_000;

// Create the table on first use (safe to run again).
let ready = null;
function ensureTable() {
  ready ??= (async () => {
    await sql`create table if not exists leaderboard (
      id          bigint generated always as identity primary key,
      run_id      uuid        not null unique,
      name        text        not null check (char_length(name) between 1 and 20),
      score       bigint      not null check (score between 0 and 10000000000000),
      outcome     text        not null check (outcome in ('unicorn','score','retire','takeover','bankrupt','removed','ousted','delisted')),
      mode        text        not null default 'normal' check (mode in ('easy','normal')),
      ended_on    text        check (char_length(ended_on) <= 20),
      created_at  timestamptz not null default now(),
      updated_at  timestamptz not null default now()
    )`;
    await sql`create index if not exists leaderboard_rank_idx on leaderboard (score desc, created_at asc)`;
  })().catch((e) => { ready = null; throw e; });
  return ready;
}

const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const fail = (status, message) => json(status, { message });

export async function GET(request) {
  if (!sql) return fail(503, 'The leaderboard is unavailable right now. Try again later.');
  try {
    await ensureTable();
    const n = Number(new URL(request.url).searchParams.get('limit'));
    const limit = Math.min(Math.max(Number.isFinite(n) && n > 0 ? Math.floor(n) : 10, 1), 50);
    const rows = await sql`select id, name, score, outcome, mode, ended_on from leaderboard
                           order by score desc, created_at asc limit ${limit}`;
    return json(200, rows.map((r) => ({ ...r, id: Number(r.id), score: Number(r.score) })));
  } catch (e) {
    console.error('leaderboard GET', e);
    return fail(500, 'The leaderboard is unavailable right now. Try again later.');
  }
}

export async function POST(request) {
  if (!sql) return fail(503, 'The leaderboard is unavailable right now. Try again later.');
  let b;
  try { b = await request.json(); } catch { return fail(400, 'Couldn\'t submit. Try again.'); }
  const run = String(b?.run || '');
  const name = String(b?.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 20);
  const score = Number(b?.score);
  const outcome = String(b?.outcome || '');
  const mode = b?.mode === 'easy' ? 'easy' : 'normal';
  const endedOn = b?.ended_on == null ? null : String(b.ended_on).slice(0, 20);
  if (!UUID.test(run)) return fail(400, 'Couldn\'t submit. Try again.');
  if (!name) return fail(400, 'Type a name first.');
  if (!Number.isSafeInteger(score) || score < 0 || score > MAX_SCORE) return fail(400, 'That score can\'t go on the leaderboard.');
  if (!OUTCOMES.has(outcome)) return fail(400, 'Only finished runs can go on the leaderboard.');
  try {
    await ensureTable();
    // Same run can submit again: keep the best score (and its outcome), always take the latest name.
    const [row] = await sql`
      insert into leaderboard as l (run_id, name, score, outcome, mode, ended_on)
      values (${run}, ${name}, ${score}, ${outcome}, ${mode}, ${endedOn})
      on conflict (run_id) do update set
        name       = excluded.name,
        score      = greatest(l.score, excluded.score),
        outcome    = case when excluded.score > l.score then excluded.outcome  else l.outcome  end,
        mode       = case when excluded.score > l.score then excluded.mode     else l.mode     end,
        ended_on   = case when excluded.score > l.score then excluded.ended_on else l.ended_on end,
        updated_at = now()
      returning l.id, l.name, l.score`;
    const [pos] = await sql`
      select (select count(*) + 1 from leaderboard x
               where x.score > me.score or (x.score = me.score and x.created_at < me.created_at)) as rank,
             (select count(*) from leaderboard) as total
      from leaderboard me where me.id = ${row.id}`;
    return json(200, [{ entry_id: Number(row.id), entry_name: row.name, rank: Number(pos.rank), total: Number(pos.total), best: Number(row.score) }]);
  } catch (e) {
    console.error('leaderboard POST', e);
    return fail(500, 'Couldn\'t submit. Try again.');
  }
}
