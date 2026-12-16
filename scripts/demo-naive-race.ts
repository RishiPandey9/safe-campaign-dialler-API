/**
 * Live "break it on purpose" demo. Safe on the shared database:
 *  - it never touches the real reserve_minutes() function or any real workspace;
 *  - the unsafe function lives in its own schema (demo_naive), dropped at the end;
 *  - the safe comparison uses one throwaway workspace, deleted at the end.
 *
 * Run:  pnpm exec tsx scripts/demo-naive-race.ts
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

const CALLERS = 50;
const BALANCE = 5;
const RESERVE = 3;

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const pool = new Pool({ connectionString: url, max: 12 }); // stays under the free-tier pooler limit
  // Open all 12 connections first, so every caller really starts at the same moment.
  const warm = await Promise.all(Array.from({ length: 12 }, () => pool.connect()));
  warm.forEach((c) => c.release());
  const wsName = `demo-naive-${randomUUID()}`;
  let wsId: string | null = null;

  try {
    // --- 1. Unsafe version: read the balance, then write it later (two separate steps). ---
    await pool.query('drop schema if exists demo_naive cascade');
    await pool.query('create schema demo_naive');
    await pool.query('create table demo_naive.account (id int primary key, balance int not null)');
    await pool.query('insert into demo_naive.account values (1, $1)', [BALANCE]);
    await pool.query(`
      create function demo_naive.reserve(p_min int) returns boolean language plpgsql as $$
      declare b int;
      begin
        select balance into b from demo_naive.account where id = 1;   -- step 1: read
        if b >= p_min then
          perform pg_sleep(0.05);                                      -- stands in for app latency
          update demo_naive.account set balance = balance - p_min where id = 1;  -- step 2: write
          return true;
        end if;
        return false;
      end $$`);

    const naive = await Promise.all(
      Array.from({ length: CALLERS }, () =>
        pool.query<{ ok: boolean }>('select demo_naive.reserve($1) as ok', [RESERVE]).then((r) => r.rows[0]!.ok),
      ),
    );
    const naiveWins = naive.filter(Boolean).length;
    const naiveBalance = (await pool.query<{ balance: number }>('select balance from demo_naive.account where id = 1')).rows[0]!.balance;

    // --- 2. Safe version: the project's real reserve_minutes(), on a throwaway workspace. ---
    const ws = await pool.query<{ id: string }>(
      'insert into workspaces (name, api_key_hash, balance_minutes) values ($1, $2, $3) returning id',
      [wsName, randomUUID(), BALANCE],
    );
    wsId = ws.rows[0]!.id;
    const safe = await Promise.all(
      Array.from({ length: CALLERS }, () =>
        pool.query<{ ok: boolean }>('select reserve_minutes($1, $2) as ok', [wsId, RESERVE]).then((r) => r.rows[0]!.ok),
      ),
    );
    const safeWins = safe.filter(Boolean).length;
    const safeBalance = (await pool.query<{ balance_minutes: number }>('select balance_minutes from workspaces where id = $1', [wsId])).rows[0]!.balance_minutes;

    console.log(`\n${CALLERS} callers each try to reserve ${RESERVE} minutes from a balance of ${BALANCE}.\n`);
    console.log('UNSAFE read-then-write :', `${naiveWins} callers "succeeded", balance ended at ${naiveBalance}`,
      naiveWins > 1 ? '  <-- OVERSPENT' : '');
    console.log('SAFE conditional UPDATE:', `${safeWins} caller  "succeeded", balance ended at ${safeBalance}`,
      safeWins === 1 && safeBalance === BALANCE - RESERVE ? '  <-- correct' : '  <-- UNEXPECTED');
  } finally {
    await pool.query('drop schema if exists demo_naive cascade');
    if (wsId) await pool.query('delete from workspaces where id = $1 and name = $2', [wsId, wsName]);
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
