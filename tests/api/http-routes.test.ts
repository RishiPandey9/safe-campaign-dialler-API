import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hashApiKey, generateApiKey } from '@/lib/auth';
import { closePool } from '@/lib/db';
import { POST as createCampaign } from '@/app/api/v1/campaigns/route';
import { POST as uploadLeads } from '@/app/api/v1/campaigns/[id]/leads/route';
import { POST as pauseCampaign } from '@/app/api/v1/campaigns/[id]/pause/route';
import { POST as startCampaign } from '@/app/api/v1/campaigns/[id]/start/route';
import { POST as addDnc } from '@/app/api/v1/dnc/route';
import { DELETE as removeDnc } from '@/app/api/v1/dnc/[phone]/route';
import { POST as topUp } from '@/app/api/admin/workspaces/[id]/topup/route';
import {
  closeTestPool,
  createCampaign as insertCampaign,
  createWorkspace,
  deleteWorkspace,
  describeDatabase,
  getTestPool,
} from '../helpers/database';

describeDatabase('HTTP route handlers', () => {
  let workspaceId: string;
  let campaignId: string;
  let apiKey: string;

  function request(
    url: string,
    method: string,
    headers: Record<string, string> = {},
    body?: BodyInit | null,
  ): Request {
    return new Request(`https://example.test${url}`, {
      method,
      headers: { authorization: `Bearer ${apiKey}`, ...headers },
      body,
    });
  }

  beforeEach(async () => {
    apiKey = generateApiKey();
    workspaceId = await createWorkspace(getTestPool());
    await getTestPool().query('update workspaces set api_key_hash = $2 where id = $1', [
      workspaceId,
      hashApiKey(apiKey),
    ]);
    campaignId = await insertCampaign(getTestPool(), workspaceId, 'draft');
  });

  afterEach(async () => {
    if (workspaceId) await deleteWorkspace(getTestPool(), workspaceId);
  });

  afterAll(async () => {
    await closeTestPool();
    await closePool();
  });

  it('auth-01 returns 401 for a wrong workspace API key', async () => {
    const response = await createCampaign(
      new Request('https://example.test/api/v1/campaigns', {
        method: 'POST',
        headers: { authorization: 'Bearer wrong-key', 'idempotency-key': randomUUID() },
        body: JSON.stringify({ name: 'Unauthorized' }),
      }),
    );
    expect(response.status).toBe(401);
  });

  it('idem-04 creates one campaign for parallel same-key real route requests', async () => {
    const key = randomUUID();
    const makeRequest = () =>
      request(
        '/api/v1/campaigns',
        'POST',
        { 'idempotency-key': key, 'content-type': 'application/json' },
        JSON.stringify({ name: 'Idempotent route campaign' }),
      );
    const responses = await Promise.all([createCampaign(makeRequest()), createCampaign(makeRequest())]);
    expect(responses.every((response) => response.status === 201 || response.status === 409)).toBe(true);
    expect(responses.some((response) => response.status === 201)).toBe(true);
    const created = await getTestPool().query<{ count: number }>(
      `select count(*)::int as count
         from campaigns
        where workspace_id = $1 and name = 'Idempotent route campaign'`,
      [workspaceId],
    );
    expect(created.rows[0]!.count).toBe(1);
  });

  it('idem-09 returns 400 when required campaign, upload, or start keys are absent', async () => {
    const createdResponse = await createCampaign(
      request('/api/v1/campaigns', 'POST', { 'content-type': 'application/json' }, '{"name":"Missing key"}'),
    );
    const uploadResponse = await uploadLeads(
      request(
        `/api/v1/campaigns/${campaignId}/leads`,
        'POST',
        { 'content-type': 'text/csv' },
        'phone\n9876543210',
      ),
      { params: Promise.resolve({ id: campaignId }) },
    );
    const startResponse = await startCampaign(
      request(`/api/v1/campaigns/${campaignId}/start`, 'POST'),
      { params: Promise.resolve({ id: campaignId }) },
    );
    expect([createdResponse.status, uploadResponse.status, startResponse.status]).toEqual([400, 400, 400]);
  });

  it('upload-08 returns 413 for a 10,001-row upload through the route', async () => {
    const csv = `phone\n${Array.from({ length: 10001 }, () => '9876543210').join('\n')}`;
    const response = await uploadLeads(
      request(
        `/api/v1/campaigns/${campaignId}/leads`,
        'POST',
        { 'idempotency-key': randomUUID(), 'content-type': 'text/csv' },
        csv,
      ),
      { params: Promise.resolve({ id: campaignId }) },
    );
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: { code: 'too_many_rows' } });
  });

  it('upload-13 accepts multipart form data with a file field', async () => {
    const formData = new FormData();
    formData.append('file', new Blob(['phone,name\n9876543210,Ada'], { type: 'text/csv' }), 'leads.csv');
    const response = await uploadLeads(
      request(
        `/api/v1/campaigns/${campaignId}/leads`,
        'POST',
        { 'idempotency-key': randomUUID() },
        formData,
      ),
      { params: Promise.resolve({ id: campaignId }) },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ accepted: 1 });
  });

  it('idem-08 allows optional idempotency keys on pause, DNC changes, and top-up', async () => {
    await getTestPool().query('update workspaces set balance_minutes = 0 where id = $1', [workspaceId]);
    await getTestPool().query("update campaigns set status = 'running' where id = $1", [campaignId]);
    process.env.ADMIN_TOKEN = 'route-test-admin-token';

    const paused = await pauseCampaign(
      request(`/api/v1/campaigns/${campaignId}/pause`, 'POST'),
      { params: Promise.resolve({ id: campaignId }) },
    );
    const added = await addDnc(
      request('/api/v1/dnc', 'POST', { 'content-type': 'application/json' }, '{"phone":"9876543210"}'),
    );
    const removed = await removeDnc(
      request('/api/v1/dnc/%2B919876543210', 'DELETE'),
      { params: Promise.resolve({ phone: '+919876543210' }) },
    );
    const toppedUp = await topUp(
      new Request(`https://example.test/api/admin/workspaces/${workspaceId}/topup`, {
        method: 'POST',
        headers: { 'x-admin-token': 'route-test-admin-token', 'content-type': 'application/json' },
        body: JSON.stringify({ minutes: 5 }),
      }),
      { params: Promise.resolve({ id: workspaceId }) },
    );

    expect([paused.status, added.status, removed.status, toppedUp.status]).toEqual([200, 200, 200, 200]);
  });
});
