import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeTestPool, describeDatabase, getTestPool } from '../helpers/database';
import type { PoolClient } from 'pg';

describeDatabase('function permissions', () => {
  let client: PoolClient | undefined;

  beforeAll(async () => {
    client = await getTestPool().connect();
    await client.query('set role anon');
  });

  afterAll(async () => {
    if (client) {
      await client.query('reset role');
      client.release();
    }
    await closeTestPool();
  });

  it('sec-01 denies anon execution of reserve_minutes', async () => {
    await expect(client!.query('select reserve_minutes($1, 3)', ['00000000-0000-0000-0000-000000000000']))
      .rejects.toMatchObject({ code: '42501' });
  });

  it('sec-01 denies anon execution of settle_call', async () => {
    await expect(
      client!.query(
        "select settle_call($1, 'answered', 1, 'answered', null)",
        ['00000000-0000-0000-0000-000000000000'],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('sec-01 denies anon execution of claim_next_lead', async () => {
    await expect(
      client!.query('select * from claim_next_lead($1, now())', [
        '00000000-0000-0000-0000-000000000000',
      ]),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('sec-01 denies anon execution of take_call_slot', async () => {
    await expect(client!.query('select take_call_slot($1)', [
      '00000000-0000-0000-0000-000000000000',
    ])).rejects.toMatchObject({ code: '42501' });
  });

  it('sec-01 denies anon execution of release_failed_dial', async () => {
    await expect(client!.query('select release_failed_dial($1)', [
      '00000000-0000-0000-0000-000000000000',
    ])).rejects.toMatchObject({ code: '42501' });
  });

  it('sec-01 denies anon execution of sweep_stuck_calls', async () => {
    await expect(client!.query('select sweep_stuck_calls(now())')).rejects.toMatchObject({ code: '42501' });
  });

  it('sec-01 denies anon execution of begin_idempotent', async () => {
    await expect(
      client!.query('select * from begin_idempotent($1, $2, $3)', [
        '00000000-0000-0000-0000-000000000000',
        'security-test',
        'hash',
      ]),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('sec-01 denies anon execution of hours_is_callable', async () => {
    await expect(client!.query('select hours_is_callable(now())')).rejects.toMatchObject({ code: '42501' });
  });

  it('sec-01 denies anon execution of next_callable_at', async () => {
    await expect(client!.query('select next_callable_at(now())')).rejects.toMatchObject({ code: '42501' });
  });

  it('sec-01 denies anon execution of reschedule_outside_hours', async () => {
    await expect(
      client!.query('select reschedule_outside_hours($1, now())', [
        '00000000-0000-0000-0000-000000000000',
      ]),
    ).rejects.toMatchObject({ code: '42501' });
  });
});
