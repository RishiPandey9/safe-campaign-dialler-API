import {
  closeTestPool,
  createWorkspace,
  deleteWorkspace,
  describeDatabase,
  getTestPool,
} from '../helpers/database';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, expect, it } from 'vitest';
import { requestHash, withIdempotency } from '@/lib/idempotency';

describeDatabase('idempotency flows', () => {
  let workspaceId: string;
  let additionalWorkspaceId: string;
  let requests: number;

  function request(key: string, rawBody: string): Request {
    return new Request('https://example.test/api/v1/campaigns', {
      method: 'POST',
      headers: { 'idempotency-key': key },
      body: rawBody,
    });
  }

  beforeEach(async () => {
    workspaceId = await createWorkspace(getTestPool());
    additionalWorkspaceId = await createWorkspace(getTestPool());
    requests = 0;
  });

  afterEach(async () => {
    await Promise.all([
      deleteWorkspace(getTestPool(), workspaceId),
      deleteWorkspace(getTestPool(), additionalWorkspaceId),
    ]);
  });

  afterAll(async () => {
    await closeTestPool();
    const { closePool } = await import('@/lib/db');
    await closePool();
  });

  it('idem-01 replays the stored response without running the handler twice', async () => {
    const key = randomUUID();
    const handler = async () => {
      requests += 1;
      return { status: 201, body: { id: 'one-campaign' } };
    };
    const first = await withIdempotency(workspaceId, request(key, '{"name":"one"}'), '{"name":"one"}', handler);
    const second = await withIdempotency(workspaceId, request(key, '{"name":"one"}'), '{"name":"one"}', handler);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(await second.json()).toEqual({ id: 'one-campaign' });
    expect(requests).toBe(1);
  });

  it('idem-02 rejects a key reused with a different body', async () => {
    const key = randomUUID();
    await withIdempotency(workspaceId, request(key, '{"name":"one"}'), '{"name":"one"}', async () => ({
      status: 201,
      body: { id: 'one' },
    }));
    await expect(
      withIdempotency(workspaceId, request(key, '{"name":"two"}'), '{"name":"two"}', async () => ({
        status: 201,
        body: { id: 'two' },
      })),
    ).rejects.toMatchObject({ code: 'idempotency_key_reused', status: 422 });
  });

  it('idem-03 treats a completed key older than 24 hours as new', async () => {
    const key = randomUUID();
    await getTestPool().query(
      `insert into idempotency_keys (workspace_id, key, request_hash, state, status, body, created_at)
       values ($1, $2, $3, 'completed', 200, '{"old":true}', now() - interval '25 hours')`,
      [workspaceId, key, randomUUID()],
    );
    const response = await withIdempotency(
      workspaceId,
      request(key, '{}'),
      '{}',
      async () => ({ status: 200, body: { fresh: true } }),
    );
    expect(await response.json()).toEqual({ fresh: true });
  });

  it('idem-05 allows the same key independently in two workspaces', async () => {
    const key = randomUUID();
    const first = await withIdempotency(
      workspaceId,
      request(key, '{}'),
      '{}',
      async () => ({ status: 200, body: { workspace: 'first' } }),
    );
    const second = await withIdempotency(
      additionalWorkspaceId,
      request(key, '{}'),
      '{}',
      async () => ({ status: 200, body: { workspace: 'second' } }),
    );
    expect(await first.json()).toEqual({ workspace: 'first' });
    expect(await second.json()).toEqual({ workspace: 'second' });
  });

  it('idem-06 retries a stale in-progress key after 60 seconds', async () => {
    const key = randomUUID();
    await getTestPool().query(
      `insert into idempotency_keys (workspace_id, key, request_hash, state, created_at)
       values ($1, $2, $3, 'in_progress', now() - interval '61 seconds')`,
      [workspaceId, key, requestHash('POST', '/api/v1/campaigns', '{}')],
    );
    const response = await withIdempotency(
      workspaceId,
      request(key, '{}'),
      '{}',
      async () => ({ status: 200, body: { retried: true } }),
    );
    expect(await response.json()).toEqual({ retried: true });
  });

  it('idem-07 returns 409 while a matching key is still in progress', async () => {
    const key = randomUUID();
    await getTestPool().query(
      `insert into idempotency_keys (workspace_id, key, request_hash, state)
       values ($1, $2, $3, 'in_progress')`,
      [workspaceId, key, requestHash('POST', '/api/v1/campaigns', '{}')],
    );
    await expect(
      withIdempotency(workspaceId, request(key, '{}'), '{}', async () => ({
        status: 200,
        body: { shouldNotRun: true },
      })),
    ).rejects.toMatchObject({ code: 'request_in_progress', status: 409 });
  });

  it('ops-04 expires abandoned in-progress keys after 24 hours', async () => {
    const key = randomUUID();
    await getTestPool().query(
      `insert into idempotency_keys (workspace_id, key, request_hash, state, created_at)
       values ($1, $2, $3, 'in_progress', now() - interval '25 hours')`,
      [workspaceId, key, randomUUID()],
    );
    const response = await withIdempotency(
      workspaceId,
      request(key, '{}'),
      '{}',
      async () => ({ status: 200, body: { recovered: true } }),
    );
    expect(await response.json()).toEqual({ recovered: true });
  });
});
