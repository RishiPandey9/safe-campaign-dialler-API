import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  closeTestPool,
  createWorkspace,
  deleteWorkspace,
  describeDatabase,
  getTestPool,
} from '../helpers/database';

describeDatabase('prepaid balance races', () => {
  let workspaceId: string;

  beforeEach(async () => {
    workspaceId = await createWorkspace(getTestPool(), { balance: 5 });
  });

  afterEach(async () => {
    if (workspaceId) await deleteWorkspace(getTestPool(), workspaceId);
  });

  afterAll(closeTestPool);

  it('bal-01 allows one call reservation when exactly 3 minutes remain', async () => {
    await getTestPool().query('update workspaces set balance_minutes = 3 where id = $1', [workspaceId]);
    const first = await getTestPool().query<{ reserved: boolean }>(
      'select reserve_minutes($1, 3) as reserved',
      [workspaceId],
    );
    const second = await getTestPool().query<{ reserved: boolean }>(
      'select reserve_minutes($1, 3) as reserved',
      [workspaceId],
    );
    expect([first.rows[0]!.reserved, second.rows[0]!.reserved].filter(Boolean)).toHaveLength(1);
    const balance = await getTestPool().query<{ balance_minutes: number }>(
      'select balance_minutes from workspaces where id = $1',
      [workspaceId],
    );
    expect(balance.rows[0]!.balance_minutes).toBe(0);
  });

  it('bal-06 allows exactly one of 50 parallel reservations against 5 minutes', async () => {
    const results = await Promise.all(
      Array.from({ length: 50 }, () =>
        getTestPool().query<{ reserved: boolean }>('select reserve_minutes($1, 3) as reserved', [workspaceId]),
      ),
    );
    expect(results.filter((result) => result.rows[0]!.reserved)).toHaveLength(1);
    const balance = await getTestPool().query<{ balance_minutes: number }>(
      'select balance_minutes from workspaces where id = $1',
      [workspaceId],
    );
    expect(balance.rows[0]!.balance_minutes).toBe(2);
  });

  it('bal-06 permits exactly 10 reservations against 30 minutes', async () => {
    await getTestPool().query('update workspaces set balance_minutes = 30 where id = $1', [workspaceId]);
    const results = await Promise.all(
      Array.from({ length: 50 }, () =>
        getTestPool().query<{ reserved: boolean }>('select reserve_minutes($1, 3) as reserved', [workspaceId]),
      ),
    );
    expect(results.filter((result) => result.rows[0]!.reserved)).toHaveLength(10);
    const balance = await getTestPool().query<{ balance_minutes: number }>(
      'select balance_minutes from workspaces where id = $1',
      [workspaceId],
    );
    expect(balance.rows[0]!.balance_minutes).toBe(0);
  });
});
