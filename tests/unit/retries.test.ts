import { describe, expect, it } from 'vitest';
import { leadStatusAfterOutcome, nextAttempt } from '@/lib/retries';

describe('retry rules', () => {
  it('hours-06 moves a 15-minute retry outside calling hours to 09:00 IST', () => {
    const now = new Date('2026-12-15T15:20:00.000Z');
    expect(nextAttempt(2, 'busy', now)?.toISOString()).toBe('2026-12-16T03:30:00.000Z');
  });

  it('retry-04 moves a retry that lands after closing to 09:00 IST', () => {
    const now = new Date('2026-12-15T15:25:00.000Z');
    expect(nextAttempt(1, 'no_answer', now)?.toISOString()).toBe('2026-12-16T03:30:00.000Z');
  });

  it('retry-06 treats a failed outcome as terminal', () => {
    expect(nextAttempt(1, 'failed', new Date('2026-12-15T12:00:00.000Z'))).toBeNull();
    expect(leadStatusAfterOutcome(1, 'failed')).toBe('failed');
  });
});
