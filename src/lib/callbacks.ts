import { query } from './db';
import { ApiError } from './errors';
import { leadStatusAfterOutcome, nextAttempt, type CallOutcome } from './retries';

export interface DiallerCallbackPayload {
  callId: string;
  outcome: CallOutcome;
  seconds: number;
}

export interface CallbackResult {
  settled: boolean;
}

/**
 * CB-01..04, RETRY-01..03, LIFE-05.
 * Settles a call at most once. Duplicate or late callbacks are ignored.
 */
export async function handleDiallerCallback(payload: DiallerCallbackPayload, now: Date): Promise<CallbackResult> {
  const { rows } = await query<{
    id: string;
    status: string;
    workspace_id: string;
    campaign_id: string;
    attempts: number;
  }>(
    `select c.id, c.status, c.workspace_id, c.campaign_id, l.attempts
       from calls c
       join leads l on l.id = c.lead_id
      where c.id = $1`,
    [payload.callId],
  );
  const call = rows[0];
  if (!call) {
    throw new ApiError('call_not_found', 404, 'Unknown call id');
  }
  // CB-04: already settled or timed out. Ignore.
  if (call.status !== 'dialling' && call.status !== 'in_progress') {
    return { settled: false };
  }
  const retryAt = nextAttempt(call.attempts, payload.outcome, now);
  const leadStatus = leadStatusAfterOutcome(call.attempts, payload.outcome);
  const res = await query<{ settled: boolean }>(
    'select settle_call($1, $2, $3, $4, $5) as settled',
    [payload.callId, payload.outcome, payload.seconds, leadStatus, retryAt],
  );
  return { settled: res.rows[0]?.settled === true };
}
