import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listRunningCampaigns } from '../src/lib/campaigns';
import { query } from '../src/lib/db';
import { FakeDialler, MAX_CALL_SECONDS } from '../src/lib/dialler/fake';
import { isCallable } from '../src/lib/hours';
import { applyClockOffset, getBackoffScale } from '../src/lib/config';

const APP_URL = (process.env.APP_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const CALLBACK_SECRET = process.env.DIALLER_CALLBACK_SECRET ?? '';
let running = true;
let lastSweep = 0;
let backoffMs = 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface ClaimRow {
  result: string;
  call_id: string | null;
  lead_id: string | null;
  phone_e164: string | null;
}

async function completeIfDone(campaignId: string): Promise<void> {
  await query(
    `update campaigns c
        set status = 'completed', completed_at = now(), updated_at = now()
      where c.id = $1
        and c.status = 'running'
        and not exists (
          select 1 from leads l
           where l.campaign_id = c.id
             and l.status in ('queued', 'retry_scheduled', 'dialling')
        )
        and not exists (
          select 1 from calls k
           where k.campaign_id = c.id
             and k.status in ('dialling', 'in_progress')
        )`,
    [campaignId],
  );
}

export async function sendCallback(
  callId: string,
  outcome: string,
  seconds: number,
  send: typeof fetch = fetch,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<void> {
  const maxRetries = 5;
  for (let retry = 0; retry <= maxRetries; retry += 1) {
    try {
      const res = await send(`${APP_URL}/api/internal/dialler/callback`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-dialler-secret': CALLBACK_SECRET,
        },
        body: JSON.stringify({ callId, outcome, seconds }),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return;
    } catch (err) {
      if (retry === maxRetries) {
        throw err;
      }
      const delay = 200 * 2 ** retry * getBackoffScale();
      await wait(delay);
    }
  }
}

export async function placeCall(
  dialler: FakeDialler,
  callId: string,
  phone: string,
  callbackSender: typeof sendCallback = sendCallback,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<void> {
  let result: ReturnType<FakeDialler['dial']>;
  try {
    result = dialler.dial(MAX_CALL_SECONDS);
  } catch (err) {
    // CB-05: dialler failed after commit. Release slot and minutes, requeue lead.
    console.error(`[dial] call ${callId} threw, releasing:`, err instanceof Error ? err.message : err);
    try {
      await query('select release_failed_dial($1)', [callId]);
    } catch (releaseErr) {
      console.error('release_failed_dial failed:', releaseErr);
    }
    return;
  }

  console.log(
    `[dial] call=${callId.slice(0, 8)} phone=${phone} -> ${result.outcome} (${result.durationSeconds}s)`,
  );
  // Simulated call duration is compressed for the demo; billing uses the full seconds.
  await wait(300);
  try {
    await callbackSender(callId, result.outcome, result.durationSeconds);
  } catch (err) {
    // Leave the call open; the sweeper is the recovery path for lost callbacks.
    console.error(
      `[callback] delivery failed for call ${callId}; leaving it open for the sweeper:`,
      err instanceof Error ? err.message : err,
    );
  }
}

interface TickOptions {
  now?: Date;
  placeCall?: typeof placeCall;
  workspaceId?: string;
}

export async function tick(dialler: FakeDialler, options: TickOptions = {}): Promise<void> {
  const wallClockNow = options.now ?? new Date();
  const now = workerTime(wallClockNow);
  if (wallClockNow.getTime() - lastSweep >= 60_000) {
    const swept = await query<{ sweep_stuck_calls: number }>(
      'select sweep_stuck_calls($1, $2) as sweep_stuck_calls',
      [wallClockNow, options.workspaceId ?? null],
    );
    const count = swept.rows[0]?.sweep_stuck_calls ?? 0;
    if (count > 0) console.log(`[sweep] timed out ${count} stuck call(s)`);
    lastSweep = wallClockNow.getTime();
  }

  const campaigns = await listRunningCampaigns(options.workspaceId);
  if (!isCallable(now)) {
    const rescheduled = new Set<string>();
    for (const campaign of campaigns) {
      if (!rescheduled.has(campaign.workspace_id)) {
        await query('select reschedule_outside_hours($1, $2)', [campaign.workspace_id, now]);
        rescheduled.add(campaign.workspace_id);
      }
    }
    return;
  }

  const place = options.placeCall ?? placeCall;
  for (const campaign of campaigns) {
    for (;;) {
      const res = await query<ClaimRow>('select * from claim_next_lead($1, $2)', [
        campaign.workspace_id,
        now,
      ]);
      const row = res.rows[0];
      if (!row) {
        break;
      }
      if (row.result === 'none' || row.result === 'cap_full' || row.result === 'no_balance') {
        if (row.result === 'none') {
          await completeIfDone(campaign.id);
        } else {
          console.log(`[claim] campaign=${campaign.id.slice(0, 8)} -> ${row.result}`);
        }
        break;
      }
      if (row.result !== 'claimed') {
        if (row.result === 'dnc' || row.result === 'outside_hours') {
          console.log(`[claim] campaign=${campaign.id.slice(0, 8)} -> ${row.result}`);
          continue;
        }
        throw new Error(`Unexpected claim result for campaign ${campaign.id}: ${row.result}`);
      }
      if (!row.call_id || !row.phone_e164) {
        throw new Error(`Claimed lead for campaign ${campaign.id} has no call ID or phone number`);
      }
      // Fire and forget so many calls can run at once.
      void place(dialler, row.call_id, row.phone_e164);
    }
  }
}

export function workerTime(now = new Date()): Date {
  return applyClockOffset(now);
}

async function main(): Promise<void> {
  const dialler = new FakeDialler();
  console.log(`Worker started. Next.js app expected at ${APP_URL}`);
  while (running) {
    try {
      await tick(dialler);
      backoffMs = 1000;
      await sleep(1000);
    } catch (err) {
      // OPS-03: database down, back off exponentially.
      console.error('Worker tick failed:', err instanceof Error ? err.message : err);
      backoffMs = Math.min(backoffMs * 2, 30_000);
      await sleep(backoffMs);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.on('SIGINT', () => {
    running = false;
  });
  process.on('SIGTERM', () => {
    running = false;
  });

  main().catch((err) => {
    console.error('Worker crashed:', err);
    process.exit(1);
  });
}
