import 'dotenv/config';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';

async function main(): Promise<void> {
  const appUrl = process.env.DATABASE_URL;
  if (!appUrl) {
    console.error('DATABASE_URL is not set');
    process.exit(1);
  }
  const dir = path.resolve(process.cwd(), 'supabase', 'migrations');
  const files = [
    '0001_schema.sql',
    '0002_functions.sql',
    '0003_dnc_call_outcome.sql',
    '0004_lock_down_functions.sql',
    '0005_reschedule_outside_hours.sql',
    '0006_app_settings.sql',
  ];
  const targets = [{ name: 'application', url: appUrl }];
  const testUrl = process.env.TEST_DATABASE_URL;
  if (testUrl && testUrl !== appUrl) {
    targets.push({ name: 'test', url: testUrl });
  }
  for (const target of targets) {
    const pool = new Pool({ connectionString: target.url, connectionTimeoutMillis: 15000 });
    try {
      for (const file of files) {
        const sql = readFileSync(path.join(dir, file), 'utf8');
        console.log(`Applying ${file} to ${target.name} database ...`);
        await pool.query(sql);
        console.log(`Applied ${file} to ${target.name} database`);
      }
    } finally {
      await pool.end();
    }
  }
}

main().catch((err: unknown) => {
  console.error('Migration failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
