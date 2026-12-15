import 'dotenv/config';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set');
    process.exit(1);
  }
  const dir = path.resolve(process.cwd(), 'supabase', 'migrations');
  const files = ['0001_schema.sql', '0002_functions.sql', '0003_dnc_call_outcome.sql'];
  const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 15000 });
  try {
    for (const file of files) {
      const sql = readFileSync(path.join(dir, file), 'utf8');
      console.log(`Applying ${file} ...`);
      await pool.query(sql);
      console.log(`Applied ${file}`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error('Migration failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
