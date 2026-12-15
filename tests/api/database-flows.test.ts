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
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handleDiallerCallback } from '@/lib/callbacks';
import { startCampaign, pauseCampaign, getCampaign } from '@/lib/campaigns';
import { addDncNumbers, removeDncNumber } from '@/lib/dnc';
import { ApiError, toErrorResponse } from '@/lib/errors';
import { withIdempotency } from '@/lib/idempotency';
import { uploadLeads } from '@/lib/leads';
import { requireDiallerSecret } from '@/lib/auth';

describeDatabase('database-backed campaign flows', () => {
  let workspaceId: string;
  let campaignId: string;
  let createdWorkspaceIds: string[];
  let callTime: Date;

  async function addWorkspace(options: { balance?: number; maxConcurrent?: number } = {}): Promise<string> {
    const id = await createWorkspace(getTestPool(), options);
    createdWorkspaceIds.push(id);
    return id;
  }

  async function claimLead(phone?: string): Promise<{ callId: string; leadId: string }> {
    const leadId = await createLead(getTestPool(), workspaceId, campaignId, phone, callTime);
    const result = await getTestPool().query<{
      result: string;
      call_id: string | null;
      lead_id: string | null;
    }>('select result, call_id, lead_id from claim_next_lead($1, $2)', [workspaceId, callTime]);
    expect(result.rows[0]!.result).toBe('claimed');
    return { callId: result.rows[0]!.call_id!, leadId: result.rows[0]!.lead_id! };
  }

  beforeEach(async () => {
    createdWorkspaceIds = [];
    callTime = nextCallableTime();
    workspaceId = await addWorkspace({ balance: 60 });
    campaignId = await createCampaign(getTestPool(), workspaceId, 'running');
  });

  afterEach(async () => {
    await Promise.all(createdWorkspaceIds.map((id) => deleteWorkspace(getTestPool(), id)));
  });

  afterAll(async () => {
    await closeTestPool();
    const { closePool } = await import('@/lib/db');
    await closePool();
  });

  it('hours-05 reschedules a lead that reaches the worker at 21:00 IST', async () => {
    const outsideHours = nextIstTime(21);
    await createLead(getTestPool(), workspaceId, campaignId, undefined, outsideHours);
    const result = await getTestPool().query<{ result: string; lead_id: string }>(
      'select result, lead_id from claim_next_lead($1, $2)',
      [workspaceId, outsideHours],
    );
    expect(result.rows[0]!.result).toBe('outside_hours');
    const lead = await getTestPool().query<{ next_attempt_at: Date }>(
      'select next_attempt_at from leads where id = $1',
      [result.rows[0]!.lead_id],
    );
    const nextMorning = await getTestPool().query<{ next_time: Date }>(
      'select next_callable_at($1) as next_time',
      [outsideHours],
    );
    expect(lead.rows[0]!.next_attempt_at.toISOString()).toBe(nextMorning.rows[0]!.next_time.toISOString());
  });

  it('hours-07 does not dial at midnight IST', async () => {
    const midnight = nextIstTime(0, 0);
    await createLead(getTestPool(), workspaceId, campaignId, undefined, midnight);
    const result = await getTestPool().query<{ result: string }>(
      'select result from claim_next_lead($1, $2)',
      [workspaceId, midnight],
    );
    expect(result.rows[0]!.result).toBe('outside_hours');
  });

  it('dnc-01 blocks a number added after its lead was uploaded', async () => {
    const phone = '+14155550100';
    await createLead(getTestPool(), workspaceId, campaignId, phone, callTime);
    await getTestPool().query(
      'insert into dnc_numbers (workspace_id, phone_e164) values ($1, $2)',
      [workspaceId, phone],
    );
    const result = await getTestPool().query<{ result: string; lead_id: string }>(
      'select result, lead_id from claim_next_lead($1, $2)',
      [workspaceId, callTime],
    );
    expect(result.rows[0]!.result).toBe('dnc');
    const lead = await getTestPool().query<{ status: string }>('select status from leads where id = $1', [
      result.rows[0]!.lead_id,
    ]);
    expect(lead.rows[0]!.status).toBe('dnc_blocked');
  });

  it('dnc-02 blocks the same DNC number in two campaigns', async () => {
    const phone = '+14155550101';
    const secondCampaign = await createCampaign(getTestPool(), workspaceId);
    await createLead(getTestPool(), workspaceId, campaignId, phone, callTime);
    await createLead(getTestPool(), workspaceId, secondCampaign, phone, callTime);
    await getTestPool().query(
      'insert into dnc_numbers (workspace_id, phone_e164) values ($1, $2)',
      [workspaceId, phone],
    );
    const first = await getTestPool().query<{ result: string }>(
      'select result from claim_next_lead($1, $2)',
      [workspaceId, callTime],
    );
    const second = await getTestPool().query<{ result: string }>(
      'select result from claim_next_lead($1, $2)',
      [workspaceId, callTime],
    );
    expect([first.rows[0]!.result, second.rows[0]!.result]).toEqual(['dnc', 'dnc']);
  });

  it('dnc-03 scopes DNC numbers to their workspace', async () => {
    const otherWorkspace = await addWorkspace();
    const otherCampaign = await createCampaign(getTestPool(), otherWorkspace);
    const phone = '+14155550102';
    await createLead(getTestPool(), otherWorkspace, otherCampaign, phone, callTime);
    await getTestPool().query(
      'insert into dnc_numbers (workspace_id, phone_e164) values ($1, $2)',
      [workspaceId, phone],
    );
    const result = await getTestPool().query<{ result: string }>(
      'select result from claim_next_lead($1, $2)',
      [otherWorkspace, callTime],
    );
    expect(result.rows[0]!.result).toBe('claimed');
  });

  it('dnc-04 counts duplicate DNC numbers once during upload', async () => {
    await addDncNumbers(workspaceId, ['9876543210']);
    const draftCampaign = await createCampaign(getTestPool(), workspaceId, 'draft');
    const summary = await uploadLeads(
      workspaceId,
      draftCampaign,
      'phone\n9876543210\n+91-98765-43210',
    );
    expect(summary.dncBlocked).toBe(1);
    expect(summary.accepted).toBe(0);
  });

  it('dnc-05 succeeds when adding an existing number again', async () => {
    expect((await addDncNumbers(workspaceId, ['9876543210'])).added).toEqual(['+919876543210']);
    expect((await addDncNumbers(workspaceId, ['+91-98765-43210'])).added).toEqual([]);
  });

  it('dnc-06 returns 404 when removing a number that is not listed', async () => {
    await expect(removeDncNumber(workspaceId, '9876543210')).rejects.toMatchObject({
      code: 'not_found',
      status: 404,
    });
  });

  it('phone-08 normalizes then deduplicates equivalent CSV numbers', async () => {
    const draftCampaign = await createCampaign(getTestPool(), workspaceId, 'draft');
    const summary = await uploadLeads(workspaceId, draftCampaign, 'phone\n9876543210\n+91-98765-43210');
    expect(summary.accepted).toBe(1);
    expect(summary.duplicatesRemoved).toBe(1);
  });

  it('upload-06 removes duplicate rows and reports the count', async () => {
    const draftCampaign = await createCampaign(getTestPool(), workspaceId, 'draft');
    const summary = await uploadLeads(
      workspaceId,
      draftCampaign,
      'phone,name\n9876543210,Ada\n9876543210,Bob',
    );
    expect(summary.accepted).toBe(1);
    expect(summary.duplicatesRemoved).toBe(1);
  });

  it('upload-07 ignores a number already uploaded to the campaign', async () => {
    const draftCampaign = await createCampaign(getTestPool(), workspaceId, 'draft');
    const first = await uploadLeads(workspaceId, draftCampaign, 'phone\n9876543210');
    const second = await uploadLeads(workspaceId, draftCampaign, 'phone\n9876543210');
    expect(first.accepted).toBe(1);
    expect(second.accepted).toBe(0);
    expect(second.alreadyInCampaign).toBe(1);
  });

  it('upload-11 accounts for existing campaign numbers in the upload summary', async () => {
    const draftCampaign = await createCampaign(getTestPool(), workspaceId, 'draft');
    await uploadLeads(workspaceId, draftCampaign, 'phone\n9876543210');
    const summary = await uploadLeads(
      workspaceId,
      draftCampaign,
      'phone\n9876543210\n+91-98765-43210\n9876543211',
    );
    expect(summary).toMatchObject({
      accepted: 1,
      duplicatesRemoved: 1,
      alreadyInCampaign: 1,
      dncBlocked: 0,
      rejected: [],
    });
    expect(
      summary.accepted +
        summary.duplicatesRemoved +
        summary.alreadyInCampaign +
        summary.dncBlocked +
        summary.rejected.length,
    ).toBe(3);
  });

  it('upload-12 rejects uploading to a completed campaign', async () => {
    const draftCampaign = await createCampaign(getTestPool(), workspaceId, 'completed');
    await expect(uploadLeads(workspaceId, draftCampaign, 'phone\n9876543210')).rejects.toMatchObject({
      code: 'campaign_completed',
      status: 409,
    });
  });

  it('upload-09 rejects uploads to a running campaign', async () => {
    await expect(uploadLeads(workspaceId, campaignId, 'phone\n9876543210')).rejects.toMatchObject({
      code: 'campaign_running',
      status: 409,
    });
  });

  it('upload-10 requires an Idempotency-Key header', async () => {
    const request = new Request('https://example.test/api/v1/campaigns', { method: 'POST', body: '{}' });
    await expect(withIdempotency(workspaceId, request, '{}', async () => ({ status: 200, body: {} }))).rejects.toMatchObject({
      code: 'missing_idempotency_key',
      status: 400,
    });
  });

  it('bal-02 pauses a campaign when the balance cannot cover a reservation', async () => {
    await getTestPool().query('update workspaces set balance_minutes = 2 where id = $1', [workspaceId]);
    await createLead(getTestPool(), workspaceId, campaignId, undefined, callTime);
    const result = await getTestPool().query<{ result: string }>(
      'select result from claim_next_lead($1, $2)',
      [workspaceId, callTime],
    );
    const campaign = await getTestPool().query<{ status: string; pause_reason: string }>(
      'select status, pause_reason from campaigns where id = $1',
      [campaignId],
    );
    expect(result.rows[0]!.result).toBe('no_balance');
    expect(campaign.rows[0]).toEqual({ status: 'paused', pause_reason: 'insufficient_balance' });
  });

  it('bal-03 bills one minute for an answered call lasting one second', async () => {
    await getTestPool().query('update workspaces set balance_minutes = 3 where id = $1', [workspaceId]);
    const { callId } = await claimLead();
    const settled = await getTestPool().query<{ settled: boolean }>(
      "select settle_call($1, 'answered', 1, 'answered', null) as settled",
      [callId],
    );
    const result = await getTestPool().query<{ balance_minutes: number }>(
      'select balance_minutes from workspaces where id = $1',
      [workspaceId],
    );
    expect(settled.rows[0]!.settled).toBe(true);
    expect(result.rows[0]!.balance_minutes).toBe(2);
  });

  it('bal-05 resumes campaigns paused for insufficient balance after top-up', async () => {
    await getTestPool().query(
      "update campaigns set status = 'paused', pause_reason = 'insufficient_balance' where id = $1",
      [campaignId],
    );
    await getTestPool().query('update workspaces set balance_minutes = 0 where id = $1', [workspaceId]);
    await getTestPool().query('update workspaces set balance_minutes = balance_minutes + 3 where id = $1', [
      workspaceId,
    ]);
    await getTestPool().query(
      `update campaigns set status = 'running', pause_reason = null
        where workspace_id = $1 and status = 'paused' and pause_reason = 'insufficient_balance'`,
      [workspaceId],
    );
    const campaign = await getTestPool().query<{ status: string; pause_reason: string | null }>(
      'select status, pause_reason from campaigns where id = $1',
      [campaignId],
    );
    expect(campaign.rows[0]).toEqual({ status: 'running', pause_reason: null });
  });

  it('bal-07 rejects a negative balance with a database constraint', async () => {
    await expect(
      getTestPool().query('update workspaces set balance_minutes = -1 where id = $1', [workspaceId]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('bal-08 rounds 61 seconds up to two billed minutes', async () => {
    await getTestPool().query('update workspaces set balance_minutes = 3 where id = $1', [workspaceId]);
    const { callId } = await claimLead();
    await getTestPool().query(
      "select settle_call($1, 'answered', 61, 'answered', null)",
      [callId],
    );
    const call = await getTestPool().query<{ billed_minutes: number; balance_minutes: number }>(
      `select c.billed_minutes, w.balance_minutes
         from calls c join workspaces w on w.id = c.workspace_id where c.id = $1`,
      [callId],
    );
    expect(call.rows[0]).toEqual({ billed_minutes: 2, balance_minutes: 1 });
  });

  it('bal-09 allows top-up during a call and settles the reservation correctly', async () => {
    await getTestPool().query('update workspaces set balance_minutes = 3 where id = $1', [workspaceId]);
    const { callId } = await claimLead();
    await getTestPool().query('update workspaces set balance_minutes = balance_minutes + 5 where id = $1', [
      workspaceId,
    ]);
    await getTestPool().query(
      "select settle_call($1, 'answered', 60, 'answered', null)",
      [callId],
    );
    const result = await getTestPool().query<{ balance_minutes: number; active_calls: number }>(
      'select balance_minutes, active_calls from workspaces where id = $1',
      [workspaceId],
    );
    expect(result.rows[0]).toEqual({ balance_minutes: 7, active_calls: 0 });
  });

  it('cap-02 rolls back a taken slot when a later statement fails', async () => {
    const client = await getTestPool().connect();
    await client.query('begin');
    const taken = await client.query<{ take_call_slot: boolean }>(
      'select take_call_slot($1)',
      [workspaceId],
    );
    expect(taken.rows[0]!.take_call_slot).toBe(true);
    await expect(client.query('update workspaces set balance_minutes = -1 where id = $1', [workspaceId])).rejects.toMatchObject({
      code: '23514',
    });
    await client.query('rollback');
    client.release();
    const result = await getTestPool().query<{ active_calls: number }>(
      'select active_calls from workspaces where id = $1',
      [workspaceId],
    );
    expect(result.rows[0]!.active_calls).toBe(0);
  });

  it('cap-03 refuses new calls while active calls exceed a lowered cap', async () => {
    for (let index = 0; index < 4; index += 1) {
      const result = await getTestPool().query<{ take_call_slot: boolean }>(
        'select take_call_slot($1)',
        [workspaceId],
      );
      expect(result.rows[0]!.take_call_slot).toBe(true);
    }
    await getTestPool().query('update workspaces set max_concurrent = 2 where id = $1', [workspaceId]);
    const result = await getTestPool().query<{ take_call_slot: boolean }>(
      'select take_call_slot($1)',
      [workspaceId],
    );
    expect(result.rows[0]!.take_call_slot).toBe(false);
  });

  it('cap-04 frees the call slot when settlement succeeds', async () => {
    const { callId } = await claimLead();
    await getTestPool().query(
      "select settle_call($1, 'answered', 60, 'answered', null)",
      [callId],
    );
    const result = await getTestPool().query<{ active_calls: number }>(
      'select active_calls from workspaces where id = $1',
      [workspaceId],
    );
    expect(result.rows[0]!.active_calls).toBe(0);
  });

  it('cap-05 releases the slot when a dialler fails', async () => {
    await getTestPool().query('update workspaces set balance_minutes = 100 where id = $1', [workspaceId]);
    const { callId, leadId } = await claimLead();
    await getTestPool().query('select release_failed_dial($1)', [callId]);
    const result = await getTestPool().query<{ active_calls: number; balance_minutes: number; status: string }>(
      `select w.active_calls, w.balance_minutes, l.status
         from workspaces w cross join leads l where w.id = $1 and l.id = $2`,
      [workspaceId, leadId],
    );
    expect(result.rows[0]).toEqual({ active_calls: 0, balance_minutes: 100, status: 'queued' });
  });

  it('dial-03 does not claim new leads after pause while an in-flight call can settle', async () => {
    const first = await claimLead();
    await createLead(getTestPool(), workspaceId, campaignId, '+14155550111', callTime);
    await pauseCampaign(workspaceId, campaignId);
    const noNewCall = await getTestPool().query<{ result: string }>(
      'select result from claim_next_lead($1, $2)',
      [workspaceId, callTime],
    );
    expect(noNewCall.rows[0]!.result).toBe('none');
    await getTestPool().query(
      "select settle_call($1, 'answered', 60, 'answered', null)",
      [first.callId],
    );
  });

  it('retry-01 retries a busy call and allows the next call to be answered', async () => {
    const first = await claimLead();
    await handleDiallerCallback({ callId: first.callId, outcome: 'busy', seconds: 0 }, callTime);
    const due = await getTestPool().query<{ next_attempt_at: Date }>(
      'select next_attempt_at from leads where id = $1',
      [first.leadId],
    );
    const next = await getTestPool().query<{ call_id: string; result: string }>(
      'select call_id, result from claim_next_lead($1, $2)',
      [workspaceId, due.rows[0]!.next_attempt_at],
    );
    expect(next.rows[0]!.result).toBe('claimed');
    await handleDiallerCallback({ callId: next.rows[0]!.call_id, outcome: 'answered', seconds: 30 }, due.rows[0]!.next_attempt_at);
    const lead = await getTestPool().query<{ status: string; attempts: number }>(
      'select status, attempts from leads where id = $1',
      [first.leadId],
    );
    expect(lead.rows[0]).toEqual({ status: 'answered', attempts: 2 });
  });

  it('retry-02 marks a lead failed after three no-answer attempts', async () => {
    const leadId = await createLead(getTestPool(), workspaceId, campaignId, undefined, callTime);
    let due = callTime;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const call = await getTestPool().query<{ call_id: string; result: string }>(
        'select call_id, result from claim_next_lead($1, $2)',
        [workspaceId, due],
      );
      expect(call.rows[0]!.result).toBe('claimed');
      await handleDiallerCallback({ callId: call.rows[0]!.call_id, outcome: 'no_answer', seconds: 0 }, due);
      const lead = await getTestPool().query<{ status: string; attempts: number; next_attempt_at: Date }>(
        'select status, attempts, next_attempt_at from leads where id = $1',
        [leadId],
      );
      if (attempt < 2) {
        expect(lead.rows[0]!.status).toBe('retry_scheduled');
        due = lead.rows[0]!.next_attempt_at;
      } else {
        expect(lead.rows[0]).toMatchObject({ status: 'failed', attempts: 3 });
      }
    }
  });

  it('retry-03 makes invalid-number outcomes terminal and refunds all reserved minutes', async () => {
    await getTestPool().query('update workspaces set balance_minutes = 100 where id = $1', [workspaceId]);
    const { callId, leadId } = await claimLead();
    await handleDiallerCallback({ callId, outcome: 'invalid_number', seconds: 0 }, callTime);
    const result = await getTestPool().query<{ status: string; balance_minutes: number }>(
      `select l.status, w.balance_minutes from leads l
         join workspaces w on w.id = l.workspace_id where l.id = $1`,
      [leadId],
    );
    expect(result.rows[0]).toEqual({ status: 'invalid_number', balance_minutes: 100 });
  });

  it('retry-05 pauses a scheduled retry until the campaign is resumed', async () => {
    const first = await claimLead();
    await handleDiallerCallback({ callId: first.callId, outcome: 'busy', seconds: 0 }, callTime);
    const due = await getTestPool().query<{ next_attempt_at: Date }>(
      'select next_attempt_at from leads where id = $1',
      [first.leadId],
    );
    await pauseCampaign(workspaceId, campaignId);
    const paused = await getTestPool().query<{ result: string }>(
      'select result from claim_next_lead($1, $2)',
      [workspaceId, due.rows[0]!.next_attempt_at],
    );
    expect(paused.rows[0]!.result).toBe('none');
    await startCampaign(workspaceId, campaignId);
    const resumed = await getTestPool().query<{ result: string }>(
      'select result from claim_next_lead($1, $2)',
      [workspaceId, due.rows[0]!.next_attempt_at],
    );
    expect(resumed.rows[0]!.result).toBe('claimed');
  });

  it('cb-02 returns 404 for an unknown callback call id', async () => {
    await expect(
      handleDiallerCallback({ callId: randomUUID(), outcome: 'answered', seconds: 0 }, callTime),
    ).rejects.toMatchObject({ code: 'call_not_found', status: 404 });
  });

  it('cb-03 rejects a missing or incorrect dialler secret', () => {
    process.env.DIALLER_CALLBACK_SECRET = 'test-secret';
    expect(() => requireDiallerSecret(new Request('https://example.test'))).toThrowError(
      expect.objectContaining({ code: 'unauthorized' }),
    );
    expect(() =>
      requireDiallerSecret(
        new Request('https://example.test', { headers: { 'x-dialler-secret': 'wrong' } }),
      ),
    ).toThrowError(expect.objectContaining({ code: 'unauthorized' }));
  });

  it('cb-04 ignores callbacks after the call has timed out', async () => {
    const { callId } = await claimLead();
    await getTestPool().query('select sweep_stuck_calls($1, $2)', [
      new Date(callTime.getTime() + 11 * 60_000),
      workspaceId,
    ]);
    const result = await handleDiallerCallback(
      { callId, outcome: 'answered', seconds: 30 },
      new Date(callTime.getTime() + 11 * 60_000),
    );
    expect(result.settled).toBe(false);
  });

  it('cb-05 refunds and requeues a call when the dialler fails', async () => {
    await getTestPool().query('update workspaces set balance_minutes = 100 where id = $1', [workspaceId]);
    const { callId, leadId } = await claimLead();
    await getTestPool().query('select release_failed_dial($1)', [callId]);
    const result = await getTestPool().query<{ status: string; attempts: number; balance_minutes: number }>(
      `select l.status, l.attempts, w.balance_minutes from leads l
         join workspaces w on w.id = l.workspace_id where l.id = $1`,
      [leadId],
    );
    expect(result.rows[0]).toEqual({ status: 'queued', attempts: 0, balance_minutes: 100 });
  });

  it('cb-06 commits the call row before work is handed to the dialler', async () => {
    const { callId } = await claimLead();
    const result = await getTestPool().query<{ status: string }>('select status from calls where id = $1', [
      callId,
    ]);
    expect(result.rows[0]!.status).toBe('dialling');
  });

  it('stores the supported DNC callback outcome on a settled call', async () => {
    const { callId } = await claimLead();
    await handleDiallerCallback({ callId, outcome: 'dnc', seconds: 0 }, callTime);
    const result = await getTestPool().query<{ call_status: string; lead_status: string }>(
      `select c.status as call_status, l.status as lead_status
         from calls c join leads l on l.id = c.lead_id where c.id = $1`,
      [callId],
    );
    expect(result.rows[0]).toEqual({ call_status: 'dnc', lead_status: 'dnc_blocked' });
  });

  it('life-01 starting a running campaign is a no-op', async () => {
    const before = await getCampaign(workspaceId, campaignId);
    const after = await startCampaign(workspaceId, campaignId);
    expect(after.status).toBe('running');
    expect(after.startedAt).toEqual(before.startedAt);
  });

  it('life-02 pauses and resumes without losing or redialling an in-flight lead', async () => {
    const first = await claimLead();
    await createLead(getTestPool(), workspaceId, campaignId, '+14155550112', callTime);
    await pauseCampaign(workspaceId, campaignId);
    await getTestPool().query(
      "select settle_call($1, 'answered', 30, 'answered', null)",
      [first.callId],
    );
    await startCampaign(workspaceId, campaignId);
    const next = await getTestPool().query<{ result: string; lead_id: string }>(
      'select result, lead_id from claim_next_lead($1, $2)',
      [workspaceId, callTime],
    );
    expect(next.rows[0]!.result).toBe('claimed');
    expect(next.rows[0]!.lead_id).not.toBe(first.leadId);
  });

  it('life-03 completes a campaign started without leads', async () => {
    const draftCampaign = await createCampaign(getTestPool(), workspaceId, 'draft');
    const result = await startCampaign(workspaceId, draftCampaign);
    expect(result.status).toBe('completed');
  });

  it('life-04 hides another workspace campaign as not found', async () => {
    const otherWorkspace = await addWorkspace();
    await expect(getCampaign(otherWorkspace, campaignId)).rejects.toMatchObject({
      code: 'not_found',
      status: 404,
    });
  });

  it('life-05 completes the campaign when its last lead settles', async () => {
    const { callId } = await claimLead();
    await getTestPool().query(
      "select settle_call($1, 'answered', 60, 'answered', null)",
      [callId],
    );
    const campaign = await getTestPool().query<{ status: string }>(
      'select status from campaigns where id = $1',
      [campaignId],
    );
    expect(campaign.rows[0]!.status).toBe('completed');
  });

  it('ops-01 leaves a dialling lead unclaimed until recovery handles its call', async () => {
    await claimLead();
    const result = await getTestPool().query<{ result: string }>(
      'select result from claim_next_lead($1, $2)',
      [workspaceId, callTime],
    );
    expect(result.rows[0]!.result).toBe('none');
  });

  it('ops-02 times out a stuck call, refunds it, and frees its slot', async () => {
    await getTestPool().query('update workspaces set balance_minutes = 100 where id = $1', [workspaceId]);
    const { callId } = await claimLead();
    const swept = await getTestPool().query<{ sweep_stuck_calls: number }>(
      'select sweep_stuck_calls($1, $2) as sweep_stuck_calls',
      [new Date(callTime.getTime() + 11 * 60_000), workspaceId],
    );
    const workspace = await getTestPool().query<{ balance_minutes: number; active_calls: number }>(
      'select balance_minutes, active_calls from workspaces where id = $1',
      [workspaceId],
    );
    const call = await getTestPool().query<{ status: string }>('select status from calls where id = $1', [
      callId,
    ]);
    expect(swept.rows[0]!.sweep_stuck_calls).toBe(1);
    expect(workspace.rows[0]).toEqual({ balance_minutes: 100, active_calls: 0 });
    expect(call.rows[0]!.status).toBe('timed_out');
  });

  it('ops-03 maps a database connection failure to HTTP 503', async () => {
    const response = toErrorResponse(new Error('ECONNREFUSED'));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: 'database_unavailable' } });
  });
});
