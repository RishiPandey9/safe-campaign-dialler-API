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

describeDatabase('lead claiming races', () => {
  let workspaceId: string;
  const callTime = nextCallableTime();

  beforeEach(async () => {
    workspaceId = await createWorkspace(getTestPool(), { balance: 30, maxConcurrent: 5 });
    const campaignId = await createCampaign(getTestPool(), workspaceId);
    await createLead(getTestPool(), workspaceId, campaignId, undefined, callTime);
  });

  afterEach(async () => {
    if (workspaceId) await deleteWorkspace(getTestPool(), workspaceId);
  });

  afterAll(closeTestPool);

  it('dial-01 allows only one of two workers to claim a lead', async () => {
    const claims = await Promise.all(
      Array.from({ length: 2 }, () =>
        getTestPool().query<{ result: string }>('select result from claim_next_lead($1, $2)', [
          workspaceId,
          callTime,
        ]),
      ),
    );
    expect(claims.flatMap((result) => result.rows).filter((row) => row.result === 'claimed')).toHaveLength(1);
  });

  it('dial-02 does not select a lead after it has moved to dialling', async () => {
    const first = await getTestPool().query<{ result: string; call_id: string | null }>(
      'select result, call_id from claim_next_lead($1, $2)',
      [workspaceId, callTime],
    );
    const second = await getTestPool().query<{ result: string }>(
      'select result from claim_next_lead($1, $2)',
      [workspaceId, callTime],
    );
    expect(first.rows[0]!.result).toBe('claimed');
    expect(second.rows[0]!.result).toBe('none');
    await getTestPool().query('select release_failed_dial($1)', [first.rows[0]!.call_id]);
  });
});
