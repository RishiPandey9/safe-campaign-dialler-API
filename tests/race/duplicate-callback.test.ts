import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  closeTestPool,
  createCampaign,
  createLead,
  createWorkspace,
  deleteWorkspace,
  describeDatabase,
  getTestPool,
  nextCallableTime,
} from '../helpers/database';

describeDatabase('callback settlement races', () => {
  let workspaceId: string;
  let callId: string;
  const callTime = nextCallableTime();

  beforeEach(async () => {
    workspaceId = await createWorkspace(getTestPool(), { balance: 3, maxConcurrent: 1 });
    const campaignId = await createCampaign(getTestPool(), workspaceId);
    await createLead(getTestPool(), workspaceId, campaignId, undefined, callTime);
    const claim = await getTestPool().query<{ result: string; call_id: string | null }>(
      'select result, call_id from claim_next_lead($1, $2)',
      [workspaceId, callTime],
    );
    expect(claim.rows[0]!.result).toBe('claimed');
    callId = claim.rows[0]!.call_id!;
  });

  afterEach(async () => {
    if (workspaceId) await deleteWorkspace(getTestPool(), workspaceId);
  });

  afterAll(closeTestPool);

  it('cb-01 settles a duplicate callback once and refunds only once', async () => {
    const results = await Promise.all(
      Array.from({ length: 2 }, () =>
        getTestPool().query<{ settled: boolean }>(
          "select settle_call($1, 'answered', 1, 'answered', null) as settled",
          [callId],
        ),
      ),
    );
    expect(results.filter((result) => result.rows[0]!.settled)).toHaveLength(1);

    const workspace = await getTestPool().query<{ balance_minutes: number; active_calls: number }>(
      'select balance_minutes, active_calls from workspaces where id = $1',
      [workspaceId],
    );
    expect(workspace.rows[0]).toEqual({ balance_minutes: 2, active_calls: 0 });
  });
});
