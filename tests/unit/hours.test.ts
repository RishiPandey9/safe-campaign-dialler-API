import { describe, expect, it } from 'vitest';
import { isCallable, nextCallableAt } from '@/lib/hours';
import { applyClockOffset } from '@/lib/config';

describe('calling hours', () => {
  it('hours-01 reschedules 08:59:59 IST to 09:00 today', () => {
    const instant = new Date('2026-12-15T03:29:59.000Z');
    expect(isCallable(instant)).toBe(false);
    expect(nextCallableAt(instant).toISOString()).toBe('2026-12-15T03:30:00.000Z');
  });

  it('hours-02 allows a call at exactly 09:00 IST', () => {
    expect(isCallable(new Date('2026-12-15T03:30:00.000Z'))).toBe(true);
  });

  it('hours-03 allows a call at 20:59:59 IST', () => {
    expect(isCallable(new Date('2026-12-15T15:29:59.000Z'))).toBe(true);
  });

  it('hours-04 reschedules 21:00 IST to 09:00 the next day', () => {
    const instant = new Date('2026-12-15T15:30:00.000Z');
    expect(isCallable(instant)).toBe(false);
    expect(nextCallableAt(instant).toISOString()).toBe('2026-12-16T03:30:00.000Z');
  });

  it('hours-08 applies IST calling hours to a UTC instant', () => {
    expect(isCallable(new Date('2026-12-15T03:30:00.000Z'))).toBe(true);
    expect(isCallable(new Date('2026-12-15T15:30:00.000Z'))).toBe(false);
  });

  it('hours-10 shifts the demo worker clock by CLOCK_OFFSET_MINUTES', () => {
    const previous = process.env.CLOCK_OFFSET_MINUTES;
    process.env.CLOCK_OFFSET_MINUTES = '120';
    try {
      const now = new Date('2026-12-15T06:30:00.000Z');
      expect(applyClockOffset(now).getTime()).toBe(now.getTime() + 2 * 60 * 60 * 1000);
    } finally {
      if (previous === undefined) delete process.env.CLOCK_OFFSET_MINUTES;
      else process.env.CLOCK_OFFSET_MINUTES = previous;
    }
  });
});
