import 'dotenv/config';
import { Pool } from 'pg';

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set');
    process.exit(1);
  }
  const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 10000 });
  try {
    const version = await pool.query<{ version: string }>('select version()');
    console.log('Connected:', version.rows[0]?.version?.split(' on ')[0]);
    const tables = await pool.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public'",
    );
    console.log('Public tables:', tables.rows.map((r) => r.table_name).join(', ') || '(none)');
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error('Database connection failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
