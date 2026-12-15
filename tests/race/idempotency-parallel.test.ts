import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  closeTestPool,
  createWorkspace,
  deleteWorkspace,
  describeDatabase,
  getTestPool,
} from '../helpers/database';

describeDatabase('idempotency races', () => {
  let workspaceId: string;

  beforeEach(async () => {
    workspaceId = await createWorkspace(getTestPool());
  });

  afterEach(async () => {
    if (workspaceId) await deleteWorkspace(getTestPool(), workspaceId);
  });

  afterAll(closeTestPool);

  it('idem-04 begins only one request for ten parallel identical keys', async () => {
    const key = randomUUID();
    const hash = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        getTestPool().query<{ state: string }>(
          'select state from begin_idempotent($1, $2, $3)',
          [workspaceId, key, hash],
        ),
      ),
    );
    const states = results.map((result) => result.rows[0]!.state);
    expect(states.filter((state) => state === 'new')).toHaveLength(1);
    expect(states.every((state) => state === 'new' || state === 'in_progress')).toBe(true);
  });
});
