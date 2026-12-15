import 'dotenv/config';
import { listRunningCampaigns } from '../src/lib/campaigns';
import { query } from '../src/lib/db';
import { FakeDialler, MAX_CALL_SECONDS } from '../src/lib/dialler/fake';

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

async function sendCallback(callId: string, outcome: string, seconds: number): Promise<void> {
  const res = await fetch(`${APP_URL}/api/internal/dialler/callback`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-dialler-secret': CALLBACK_SECRET,
    },
    body: JSON.stringify({ callId, outcome, seconds }),
  });
  if (!res.ok) {
    console.error(`Callback failed for call ${callId}: HTTP ${res.status}`);
  }
}

async function placeCall(dialler: FakeDialler, callId: string, phone: string): Promise<void> {
  try {
    const result = dialler.dial(MAX_CALL_SECONDS);
    console.log(
      `[dial] call=${callId.slice(0, 8)} phone=${phone} -> ${result.outcome} (${result.durationSeconds}s)`,
    );
    // Simulated call duration is compressed for the demo; billing uses the full seconds.
    await sleep(300);
    await sendCallback(callId, result.outcome, result.durationSeconds);
  } catch (err) {
    // CB-05: dialler failed after commit. Release slot and minutes, requeue lead.
    console.error(`[dial] call ${callId} threw, releasing:`, err instanceof Error ? err.message : err);
    try {
      await query('select release_failed_dial($1)', [callId]);
    } catch (releaseErr) {
      console.error('release_failed_dial failed:', releaseErr);
    }
  }
}

async function tick(dialler: FakeDialler): Promise<void> {
  const now = Date.now();
  if (now - lastSweep >= 60_000) {
    const swept = await query<{ sweep_stuck_calls: number }>(
      'select sweep_stuck_calls($1) as sweep_stuck_calls',
      [new Date()],
    );
    const count = swept.rows[0]?.sweep_stuck_calls ?? 0;
    if (count > 0) console.log(`[sweep] timed out ${count} stuck call(s)`);
    lastSweep = now;
  }

  const campaigns = await listRunningCampaigns();
  for (const campaign of campaigns) {
    for (let i = 0; i < 20; i += 1) {
      const res = await query<ClaimRow>('select * from claim_next_lead($1, $2)', [
        campaign.workspace_id,
        new Date(),
      ]);
      const row = res.rows[0];
      if (!row || row.result !== 'claimed' || !row.call_id || !row.phone_e164) {
        if (row && row.result === 'none') {
          await completeIfDone(campaign.id);
        } else if (row && row.result !== 'none') {
          console.log(`[claim] campaign=${campaign.id.slice(0, 8)} -> ${row.result}`);
        }
        break;
      }
      // Fire and forget so many calls can run at once.
      void placeCall(dialler, row.call_id, row.phone_e164);
    }
  }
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
