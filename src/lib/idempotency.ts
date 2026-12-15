import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { query } from './db';
import { ApiError } from './errors';

export interface IdempotentOutcome {
  status: number;
  body: unknown;
}

export function requestHash(method: string, pathname: string, rawBody: string): string {
  return crypto.createHash('sha256').update(`${method} ${pathname}:${rawBody}`).digest('hex');
}

/**
 * IDEM-01..05, OPS-04, UPLOAD-10.
 * Runs the handler at most once per (workspace, Idempotency-Key) and replays the stored response.
 */
export async function withIdempotency(
  workspaceId: string,
  request: Request,
  rawBody: string,
  handler: () => Promise<IdempotentOutcome>,
): Promise<NextResponse> {
  const key = request.headers.get('idempotency-key');
  if (!key || key.trim() === '') {
    throw new ApiError('missing_idempotency_key', 400, 'Idempotency-Key header is required');
  }

  const url = new URL(request.url);
  const hash = requestHash(request.method, url.pathname, rawBody);
  const { rows } = await query<{ state: string; status: number | null; body: unknown }>(
    'select state, status, body from begin_idempotent($1, $2, $3)',
    [workspaceId, key.trim(), hash],
  );
  const row = rows[0];
  if (!row) {
    throw new ApiError('internal_error', 500, 'Idempotency check failed');
  }
  if (row.state === 'mismatch') {
    throw new ApiError('idempotency_key_reused', 422, 'Idempotency-Key was already used with a different request body');
  }
  if (row.state === 'in_progress') {
    throw new ApiError('request_in_progress', 409, 'A request with this Idempotency-Key is still in progress');
  }
  if (row.state === 'replay') {
    return NextResponse.json(row.body, { status: row.status ?? 200 });
  }
  try {
    const outcome = await handler();
    await query(
      "update idempotency_keys set state = 'completed', status = $3, body = $4::jsonb where workspace_id = $1 and key = $2",
      [workspaceId, key.trim(), outcome.status, JSON.stringify(outcome.body)],
    );
    return NextResponse.json(outcome.body, { status: outcome.status });
  } catch (err) {
    try {
      await query('delete from idempotency_keys where workspace_id = $1 and key = $2', [
        workspaceId,
        key.trim(),
      ]);
    } catch (cleanupError) {
      throw new AggregateError(
        [err, cleanupError],
        'The request failed and its idempotency record could not be cleared.',
      );
    }
    throw err;
  }
}

export async function withOptionalIdempotency(
  workspaceId: string,
  request: Request,
  rawBody: string,
  handler: () => Promise<IdempotentOutcome>,
): Promise<NextResponse> {
  const key = request.headers.get('idempotency-key');
  if (key && key.trim() !== '') {
    return withIdempotency(workspaceId, request, rawBody, handler);
  }
  const outcome = await handler();
  return NextResponse.json(outcome.body, { status: outcome.status });
}
