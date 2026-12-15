import 'dotenv/config';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { query } from '../src/lib/db';
import { generateApiKey, hashApiKey } from '../src/lib/auth';
import { closePool } from '../src/lib/db';
import { applyClockOffset } from '../src/lib/config';

function parseArgs(argv: string[]): { command: string; flags: Record<string, string> } {
  const [command = '', ...rest] = argv;
  const flags: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i] ?? '';
    if (arg.startsWith('--')) {
      const name = arg.slice(2);
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[name] = next;
        i += 1;
      } else {
        flags[name] = 'true';
      }
    }
  }
  return { command, flags };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createWorkspace(flags: Record<string, string>): Promise<void> {
  const name = flags.name ?? 'Demo Co';
  const minutes = Number(flags.minutes ?? 60);
  const maxConcurrent = Number(flags['max-concurrent'] ?? 5);
  if (!Number.isInteger(minutes) || minutes < 0) {
    throw new Error('--minutes must be a non-negative integer');
  }
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
    throw new Error('--max-concurrent must be a positive integer');
  }
  const apiKey = generateApiKey();
  const res = await query<{ id: string; name: string; balance_minutes: number; max_concurrent: number }>(
    `insert into workspaces (name, api_key_hash, balance_minutes, max_concurrent)
     values ($1, $2, $3, $4)
     returning id, name, balance_minutes, max_concurrent`,
    [name, hashApiKey(apiKey), minutes, maxConcurrent],
  );
  const ws = res.rows[0];
  if (!ws) throw new Error('Failed to create workspace');
  console.log('Workspace created');
  console.log(`  workspace id : ${ws.id}`);
  console.log(`  name         : ${ws.name}`);
  console.log(`  minutes      : ${ws.balance_minutes}`);
  console.log(`  max concurrent: ${ws.max_concurrent}`);
  console.log('');
  console.log('API key (shown once, save it now):');
  console.log(`  ${apiKey}`);
  console.log('');
  console.log('Demo command:');
  console.log(`  pnpm cli demo --file samples/leads.csv --api-key ${apiKey}`);
}

async function topup(flags: Record<string, string>): Promise<void> {
  const id = flags.workspace;
  const minutes = Number(flags.minutes);
  if (!id || !Number.isInteger(minutes) || minutes <= 0) {
    throw new Error('Usage: topup --workspace <id> --minutes <n>');
  }
  const res = await query<{ id: string; balance_minutes: number }>(
    'update workspaces set balance_minutes = balance_minutes + $2 where id = $1 returning id, balance_minutes',
    [id, minutes],
  );
  const ws = res.rows[0];
  if (!ws) throw new Error('Workspace not found');
  console.log(`Workspace ${ws.id} balance: ${ws.balance_minutes} minutes`);
}

async function addDnc(flags: Record<string, string>): Promise<void> {
  const id = flags.workspace;
  const phone = flags.phone;
  if (!id || !phone) {
    throw new Error('Usage: add-dnc --workspace <id> --phone <number>');
  }
  await query(
    'insert into dnc_numbers (workspace_id, phone_e164) values ($1, $2) on conflict do nothing',
    [id, phone],
  );
  console.log(`Added ${phone} to DNC for workspace ${id}`);
}

async function apiRequest(
  baseUrl: string,
  apiKey: string,
  method: string,
  path: string,
  body?: { json?: unknown; text?: string; contentType?: string },
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${apiKey}`,
    'idempotency-key': crypto.randomUUID(),
  };
  let payload: string | undefined;
  if (body?.json !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body.json);
  } else if (body?.text !== undefined) {
    headers['content-type'] = body.contentType ?? 'text/csv';
    payload = body.text;
  }
  const res = await fetch(`${baseUrl}${path}`, { method, headers, body: payload });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`${method} ${path} failed: HTTP ${res.status} ${text}`);
  }
  return { status: res.status, json };
}

async function demo(flags: Record<string, string>): Promise<void> {
  const baseUrl = (flags['base-url'] ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
  const apiKey = flags['api-key'] ?? process.env.DEMO_API_KEY;
  const file = flags.file ?? 'samples/leads.csv';
  const maxSeconds = Number(flags.seconds ?? 30);
  if (!apiKey) {
    throw new Error('Pass --api-key <key> or set DEMO_API_KEY. Run `pnpm cli create-workspace` first.');
  }
  const csv = readFileSync(file, 'utf8');

  const created = await apiRequest(baseUrl, apiKey, 'POST', '/api/v1/campaigns', {
    json: { name: `Demo ${new Date().toISOString()}` },
  });
  const campaignId = String(created.json.id);
  console.log(`Campaign created: ${campaignId}`);

  // Put the sample DNC number on the workspace list so the demo shows a DNC block.
  await apiRequest(baseUrl, apiKey, 'POST', '/api/v1/dnc', { json: { phone: '9999999999' } });
  const uploaded = await apiRequest(baseUrl, apiKey, 'POST', `/api/v1/campaigns/${campaignId}/leads`, {
    text: csv,
    contentType: 'text/csv',
  });
  console.log('Upload summary:', JSON.stringify(uploaded.json));

  await apiRequest(baseUrl, apiKey, 'POST', `/api/v1/campaigns/${campaignId}/start`, { text: '' });
  console.log('Campaign started. Watching every second...');
  console.log('');

  const deadline = Date.now() + maxSeconds * 1000;
  while (Date.now() < deadline) {
    const res = await apiRequest(baseUrl, apiKey, 'GET', `/api/v1/campaigns/${campaignId}`);
    const leads = (res.json.leads ?? {}) as Record<string, number>;
    const time = new Date().toISOString().slice(11, 19);
    console.log(
      `${time} UTC | worker-time=${applyClockOffset().toISOString()} | status=${String(res.json.status).padEnd(9)} | balance=${String(res.json.balanceMinutes ?? 0)} | active=${String(res.json.activeCalls ?? 0)} | queued=${leads.queued ?? 0} dialling=${leads.dialling ?? 0} retry=${leads.retry_scheduled ?? 0} answered=${leads.answered ?? 0} failed=${leads.failed ?? 0} dnc=${leads.dnc_blocked ?? 0}`,
    );
    if (res.json.status === 'completed') {
      console.log('Campaign completed.');
      break;
    }
    await sleep(1000);
  }
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  switch (command) {
    case 'create-workspace':
      await createWorkspace(flags);
      break;
    case 'topup':
      await topup(flags);
      break;
    case 'add-dnc':
      await addDnc(flags);
      break;
    case 'demo':
      await demo(flags);
      break;
    default:
      console.log('Commands:');
      console.log('  create-workspace --name "Demo Co" --minutes 60 [--max-concurrent 5]');
      console.log('  topup --workspace <id> --minutes <n>');
      console.log('  add-dnc --workspace <id> --phone <e164>');
      console.log('  demo --file samples/leads.csv --api-key <key> [--base-url http://127.0.0.1:3000] [--seconds 30]');
      break;
  }
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });
