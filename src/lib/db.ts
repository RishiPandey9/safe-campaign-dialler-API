import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { getEnv } from './env';

let appPool: Pool | null = null;

export function getPool(): Pool {
  if (!appPool) {
    const env = getEnv();
    appPool = new Pool({
      connectionString: env.DATABASE_URL,
      max: process.env.ALLOW_TESTS_ON_APP_DB === '1' ? 3 : 10,
      connectionTimeoutMillis: 10000,
      idleTimeoutMillis: 30000,
    });
  }
  return appPool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<{ rows: T[]; rowCount: number }> {
  const result = await getPool().query<T>(text, params);
  return { rows: result.rows, rowCount: result.rowCount ?? 0 };
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
}

export async function closePool(): Promise<void> {
  if (appPool) {
    await appPool.end();
    appPool = null;
  }
}
