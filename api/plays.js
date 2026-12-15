// Clinic Genie: The Game: play counter (Vercel Function + Neon Postgres).
// POST /api/plays   { run }   count a new game (once per run)
// GET  /api/plays             { plays, top }: how many games were played and the top score
// The connection string stays on the server (Vercel env var from the Neon integration).
import { neon } from '@neondatabase/serverless';

const DB_URL = process.env.CG_GAME_STORAGE_DATABASE_URL || process.env.DATABASE_URL;
const sql = DB_URL ? neon(DB_URL) : null;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Create the table on first use (safe to run again).
let ready = null;
function ensureTable() {
  ready ??= (async () => {
    await sql`create table if not exists plays (
      run_id      uuid        primary key,
      created_at  timestamptz not null default now()
    )`;
  })().catch((e) => { ready = null; throw e; });
  return ready;
}

const json = (status, body, cache = 'no-store') => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': cache },
});

export async function GET() {
  if (!sql) return json(503, { message: 'The play counter is unavailable right now.' });
  try {
    await ensureTable();
    // A run that reached the leaderboard counts as played, even if its start was never recorded.
    const [count] = await sql`
      select count(*) as plays from (
        select run_id from plays
        union
        select run_id from leaderboard
      ) runs`.catch((e) => {
        // The leaderboard table is created on its first use, so it may not exist yet.
        if (e?.code !== '42P01') throw e;
        return sql`select count(*) as plays from plays`;
      });
    const top = await sql`select name, score from leaderboard order by score desc, created_at asc limit 1`
      .catch((e) => { if (e?.code !== '42P01') throw e; return []; });
    return json(200, {
      plays: Number(count.plays),
      top: top[0] ? { name: top[0].name, score: Number(top[0].score) } : null,
    }, 'public, s-maxage=30, stale-while-revalidate=300');
  } catch (e) {
    console.error('plays GET', e);
    return json(500, { message: 'The play counter is unavailable right now.' });
  }
}

export async function POST(request) {
  if (!sql) return json(503, { message: 'The play counter is unavailable right now.' });
  let b;
  try { b = await request.json(); } catch { return json(400, { message: 'Bad request.' }); }
  const run = String(b?.run || '');
  if (!UUID.test(run)) return json(400, { message: 'Bad request.' });
  try {
    await ensureTable();
    await sql`insert into plays (run_id) values (${run}) on conflict (run_id) do nothing`;
    return json(200, { ok: true });
  } catch (e) {
    console.error('plays POST', e);
    return json(500, { message: 'Couldn\'t count this game.' });
  }
}
