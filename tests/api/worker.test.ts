import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeDialler } from '@/lib/dialler/fake';
import {
  closeTestPool,
  createCampaign,
  createLead,
  createWorkspace,
  deleteWorkspace,
  describeDatabase,
  getTestPool,
  nextCallableTime,
  nextIstTime,
} from '../helpers/database';
import { closePool, query } from '@/lib/db';
import { sendCallback, placeCall, tick } from '../../worker/index';

describeDatabase('worker recovery and claim loops', () => {
  let workspaceId: string;
  let campaignId: string;

  beforeEach(async () => {
    workspaceId = await createWorkspace(getTestPool(), { balance: 100, maxConcurrent: 5 });
    campaignId = await createCampaign(getTestPool(), workspaceId, 'running');
  });

  afterEach(async () => {
    if (workspaceId) await deleteWorkspace(getTestPool(), workspaceId);
  });

  afterAll(async () => {
    await closeTestPool();
    await closePool();
  });

  it('cb-07 leaves a claimed call and its reservation open when callback delivery fails', async () => {
    const phone = '+14155550199';
    const callTime = nextCallableTime();
    await createLead(getTestPool(), workspaceId, campaignId, phone, callTime);
    const claimed = await getTestPool().query<{ result: string; call_id: string }>(
      'select result, call_id from claim_next_lead($1, $2)',
      [workspaceId, callTime],
    );
    expect(claimed.rows[0]!.result).toBe('claimed');

    let attempts = 0;
    const callbackSender = (callId: string, outcome: string, seconds: number) =>
      sendCallback(
        callId,
        outcome,
        seconds,
        async () => {
          attempts += 1;
          throw new Error('callback unavailable');
        },
        async () => undefined,
      );
    await placeCall(new FakeDialler(), claimed.rows[0]!.call_id, phone, callbackSender, async () => undefined);

    const state = await getTestPool().query<{
      lead_status: string;
      call_status: string;
      active_calls: number;
      balance_minutes: number;
    }>(
      `select l.status as lead_status, c.status as call_status,
              w.active_calls, w.balance_minutes
         from leads l
         join calls c on c.id = l.last_call_id
         join workspaces w on w.id = l.workspace_id
        where l.workspace_id = $1 and c.id = $2 and l.id = c.lead_id`,
      [workspaceId, claimed.rows[0]!.call_id],
    );
    expect(attempts).toBe(6);
    expect(state.rows[0]).toMatchObject({
      lead_status: 'dialling',
      call_status: 'dialling',
      active_calls: 1,
      balance_minutes: 97,
    });
  });

  it('dnc-07 processes 50 DNC leads and claims all 3 valid leads in one tick', async () => {
    const callTime = nextCallableTime();
    const dncPhones = Array.from({ length: 50 }, (_, index) => `+1415555${String(index).padStart(4, '0')}`);
    const validPhones = ['+14155559001', '+14155559002', '+14155559003'];
    for (const phone of dncPhones) {
      await getTestPool().query(
        'insert into dnc_numbers (workspace_id, phone_e164) values ($1, $2)',
        [workspaceId, phone],
      );
      await createLead(getTestPool(), workspaceId, campaignId, phone, callTime);
    }
    for (const phone of validPhones) {
      await createLead(getTestPool(), workspaceId, campaignId, phone, callTime);
    }

    await tick(new FakeDialler(), {
      now: callTime,
      workspaceId,
      placeCall: async () => undefined,
    });

    const counts = await getTestPool().query<{ status: string; count: number }>(
      'select status, count(*)::int as count from leads where campaign_id = $1 group by status',
      [campaignId],
    );
    expect(Object.fromEntries(counts.rows.map(({ status, count }) => [status, count]))).toEqual({
      dnc_blocked: 50,
      dialling: 3,
    });
  });

  it('hours-09 reschedules 100 due leads with one set-based call at 21:00 IST', async () => {
    const outsideHours = nextIstTime(21);
    const phones = Array.from({ length: 100 }, (_, index) => `+1415556${String(index).padStart(4, '0')}`);
    for (const phone of phones) {
      await createLead(getTestPool(), workspaceId, campaignId, phone, outsideHours);
    }

    const rescheduled = await query<{ reschedule_outside_hours: number }>(
      'select reschedule_outside_hours($1, $2) as reschedule_outside_hours',
      [workspaceId, outsideHours],
    );
    const expected = await getTestPool().query<{ next_callable_at: Date }>(
      'select next_callable_at($1) as next_callable_at',
      [outsideHours],
    );
    const summary = await getTestPool().query<{ count: number; min_time: Date; max_time: Date }>(
      `select count(*)::int as count, min(next_attempt_at) as min_time, max(next_attempt_at) as max_time
         from leads where campaign_id = $1`,
      [campaignId],
    );

    expect(rescheduled.rows[0]!.reschedule_outside_hours).toBe(100);
    expect(summary.rows[0]!.count).toBe(100);
    expect(summary.rows[0]!.min_time.toISOString()).toBe(expected.rows[0]!.next_callable_at.toISOString());
    expect(summary.rows[0]!.max_time.toISOString()).toBe(expected.rows[0]!.next_callable_at.toISOString());
  });
});
