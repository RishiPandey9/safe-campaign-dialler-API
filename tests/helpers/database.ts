import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { describe } from 'vitest';

function databaseIdentity(value: string): string {
  const url = new URL(value);
  const directProjectRef = url.hostname.match(/^db\.([^.]+)\.supabase\.co$/i)?.[1]?.toLowerCase();
  const poolerProjectRef = decodeURIComponent(url.username).match(/^postgres\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  const projectRef = directProjectRef ?? poolerProjectRef;
  const server = projectRef ? `supabase:${projectRef}` : url.hostname.toLowerCase();
  return `${server}${url.pathname}`;
}

const appUrl = process.env.DATABASE_URL;
const testUrl = process.env.TEST_DATABASE_URL;
const sameDatabase =
  appUrl !== undefined &&
  testUrl !== undefined &&
  databaseIdentity(appUrl) === databaseIdentity(testUrl);
const allowTestsOnAppDb = process.env.ALLOW_TESTS_ON_APP_DB === '1';

const requireDatabaseTests =
  process.env.CI?.toLowerCase() === 'true' || process.env.REQUIRE_DB_TESTS === '1';

if (requireDatabaseTests && (!appUrl || !testUrl || (sameDatabase && !allowTestsOnAppDb))) {
  throw new Error(
    'Database-backed tests are required, but TEST_DATABASE_URL is missing or points to DATABASE_URL without ALLOW_TESTS_ON_APP_DB=1.',
  );
}

if (sameDatabase && allowTestsOnAppDb) {
  console.warn(
    '\n!!! WARNING: DATABASE TESTS ARE USING THE APPLICATION DATABASE. Tests create and delete fixture workspaces. Only uniquely named test workspaces will be created and removed. !!!\n',
  );
}

export const canUseTestDatabase = Boolean(testUrl && appUrl && (!sameDatabase || allowTestsOnAppDb));
export const describeDatabase = canUseTestDatabase ? describe : describe.skip;

if (canUseTestDatabase && testUrl) {
  process.env.DATABASE_URL = testUrl;
} else {
  console.warn(
    'Database-backed tests are skipped. Configure a separate TEST_DATABASE_URL, or set TEST_DATABASE_URL equal to DATABASE_URL and explicitly opt in with ALLOW_TESTS_ON_APP_DB=1.',
  );
}

let pool: Pool | undefined;

export function getTestPool(): Pool {
  if (!canUseTestDatabase || !testUrl) {
    throw new Error(
      'Database tests require TEST_DATABASE_URL and, when it matches DATABASE_URL, ALLOW_TESTS_ON_APP_DB=1.',
    );
  }
  pool ??= new Pool({
    connectionString: testUrl,
    max: 12,
    connectionTimeoutMillis: 10000,
  });
  return pool;
}

export async function closeTestPool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = undefined;
  }
}

export async function createWorkspace(
  database: Pool,
  options: { balance?: number; maxConcurrent?: number } = {},
): Promise<string> {
  const result = await database.query<{ id: string }>(
    `insert into workspaces (name, api_key_hash, balance_minutes, max_concurrent)
     values ($1, $2, $3, $4)
     returning id`,
    [`test-${randomUUID()}`, randomUUID(), options.balance ?? 60, options.maxConcurrent ?? 5],
  );
  return result.rows[0]!.id;
}

export async function createCampaign(
  database: Pool,
  workspaceId: string,
  status: 'draft' | 'running' | 'paused' | 'completed' = 'running',
): Promise<string> {
  const result = await database.query<{ id: string }>(
    'insert into campaigns (workspace_id, name, status) values ($1, $2, $3) returning id',
    [workspaceId, `test-${randomUUID()}`, status],
  );
  return result.rows[0]!.id;
}

export async function createLead(
  database: Pool,
  workspaceId: string,
  campaignId: string,
  phone: string = `+1${String(Math.floor(Math.random() * 9000000000) + 1000000000)}`,
  nextAttemptAt: Date = new Date(),
): Promise<string> {
  const result = await database.query<{ id: string }>(
    `insert into leads (workspace_id, campaign_id, phone_e164, next_attempt_at)
     values ($1, $2, $3, $4)
     returning id`,
    [workspaceId, campaignId, phone, nextAttemptAt],
  );
  return result.rows[0]!.id;
}

export function nextCallableTime(): Date {
  return nextIstTime(12, 0);
}

export function nextIstTime(hour: number, minute: number = 0): Date {
  const now = Date.now();
  const shifted = new Date(now + 330 * 60 * 1000);
  let target =
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(), hour, minute) -
    330 * 60 * 1000;
  if (target <= now) target += 24 * 60 * 60 * 1000;
  return new Date(target);
}

export async function deleteWorkspace(database: Pool, workspaceId: string): Promise<void> {
  await database.query('delete from workspaces where id = $1', [workspaceId]);
}
