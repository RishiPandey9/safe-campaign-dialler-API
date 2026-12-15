import { BACKOFF_MINUTES, getBackoffScale, MAX_ATTEMPTS } from './config';
import { addMinutes, nextCallableAt } from './hours';

export type CallOutcome = 'answered' | 'busy' | 'no_answer' | 'failed' | 'invalid_number' | 'dnc';
export type LeadStatus = 'queued' | 'dialling' | 'retry_scheduled' | 'answered' | 'failed' | 'invalid_number' | 'dnc_blocked';

const RETRYABLE: ReadonlySet<CallOutcome> = new Set(['busy', 'no_answer']);

export function isRetryable(outcome: CallOutcome): boolean {
  return RETRYABLE.has(outcome);
}

/**
 * Returns the next attempt time, or null when no retry should happen.
 * `attempts` is the number of calls already made.
 */
export function nextAttempt(attempts: number, outcome: CallOutcome, now: Date): Date | null {
  if (!isRetryable(outcome)) return null;
  if (attempts >= MAX_ATTEMPTS) return null;
  const backoffIndex = Math.max(0, Math.min(attempts - 1, BACKOFF_MINUTES.length - 1));
  const backoff = (BACKOFF_MINUTES[backoffIndex] ?? BACKOFF_MINUTES[BACKOFF_MINUTES.length - 1]!) *
    getBackoffScale();
  return nextCallableAt(addMinutes(now, backoff));
}

export function leadStatusAfterOutcome(attempts: number, outcome: CallOutcome): LeadStatus {
  switch (outcome) {
    case 'answered':
      return 'answered';
    case 'invalid_number':
      return 'invalid_number';
    case 'failed':
      return 'failed';
    case 'dnc':
      return 'dnc_blocked';
    default: {
      // busy or no_answer
      const retry = nextAttempt(attempts, outcome, new Date(0));
      return retry === null ? 'failed' : 'retry_scheduled';
    }
  }
}
