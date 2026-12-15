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

describeDatabase('call concurrency races', () => {
  let workspaceId: string;
  let campaignId: string;
  const callTime = nextCallableTime();

  beforeEach(async () => {
    workspaceId = await createWorkspace(getTestPool(), { balance: 60, maxConcurrent: 5 });
    campaignId = await createCampaign(getTestPool(), workspaceId);
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        createLead(getTestPool(), workspaceId, campaignId, `+1415555${String(index).padStart(4, '0')}`, callTime),
      ),
    );
  });

  afterEach(async () => {
    if (workspaceId) await deleteWorkspace(getTestPool(), workspaceId);
  });

  afterAll(closeTestPool);

  it('cap-01 never claims more calls than the workspace cap', async () => {
    const claims = await Promise.all(
      Array.from({ length: 20 }, () =>
        getTestPool().query<{ result: string; call_id: string | null }>(
          'select result, call_id from claim_next_lead($1, $2)',
          [workspaceId, callTime],
        ),
      ),
    );
    const claimed = claims.flatMap((result) => result.rows).filter((row) => row.result === 'claimed');
    expect(claimed).toHaveLength(5);

    const active = await getTestPool().query<{ active_calls: number }>(
      'select active_calls from workspaces where id = $1',
      [workspaceId],
    );
    expect(active.rows[0]!.active_calls).toBe(5);

    const releases = await Promise.all(
      claimed.map((row) =>
        getTestPool().query<{ released: boolean }>('select release_failed_dial($1) as released', [row.call_id]),
      ),
    );
    expect(releases.every((result) => result.rows[0]!.released)).toBe(true);
    const final = await getTestPool().query<{ active_calls: number }>(
      'select active_calls from workspaces where id = $1',
      [workspaceId],
    );
    expect(final.rows[0]!.active_calls).toBe(0);
  });

  it('cap-06 samples a maximum of five active calls while workers claim and settle leads', async () => {
    let sampling = true;
    let maximumObserved = 0;
    let observedFive!: () => void;
    const fiveObserved = new Promise<void>((resolve) => {
      observedFive = resolve;
    });
    const sampler = (async () => {
      while (sampling) {
        const result = await getTestPool().query<{ active_calls: number }>(
          'select active_calls from workspaces where id = $1',
          [workspaceId],
        );
        maximumObserved = Math.max(maximumObserved, result.rows[0]!.active_calls);
        if (maximumObserved === 5) observedFive();
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
    })();

    try {
      let completed = false;
      while (!completed) {
        const claims = await Promise.all(
          Array.from({ length: 20 }, () =>
            getTestPool().query<{ result: string; call_id: string | null }>(
              'select result, call_id from claim_next_lead($1, $2)',
              [workspaceId, callTime],
            ),
          ),
        );
        const claimed = claims.flatMap((result) => result.rows).filter((row) => row.result === 'claimed');
        if (claimed.length === 0) {
          completed = true;
          continue;
        }
        if (maximumObserved < 5) await fiveObserved;
        await Promise.all(
          claimed.map((row) =>
            getTestPool().query(
              "select settle_call($1, 'failed', 0, 'failed', null)",
              [row.call_id],
            ),
          ),
        );
      }
    } finally {
      sampling = false;
      await sampler;
    }

    expect(maximumObserved).toBe(5);
    const final = await getTestPool().query<{ active_calls: number }>(
      'select active_calls from workspaces where id = $1',
      [workspaceId],
    );
    expect(final.rows[0]!.active_calls).toBe(0);
  });
});
