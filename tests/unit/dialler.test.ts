import { describe, expect, it } from 'vitest';
import { capCallDuration, FakeDialler } from '@/lib/dialler/fake';

describe('fake dialler', () => {
  it('bal-04 caps a requested duration at 180 seconds', () => {
    expect(capCallDuration(181)).toBe(180);
  });

  it('returns a repeatable sequence for the same seed', () => {
    const first = new FakeDialler(42);
    const second = new FakeDialler(42);
    expect(Array.from({ length: 10 }, () => first.dial())).toEqual(
      Array.from({ length: 10 }, () => second.dial()),
    );
  });
});
