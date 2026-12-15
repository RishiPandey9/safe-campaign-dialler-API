import { DIALLER_SEED } from '../config';

export type FakeOutcome = 'answered' | 'busy' | 'no_answer' | 'failed';

export interface FakeDialResult {
  outcome: FakeOutcome;
  durationSeconds: number;
}

export const MAX_CALL_SECONDS = 180;

/** mulberry32: small seeded PRNG, deterministic across runs. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function capCallDuration(seconds: number, maxSeconds: number = MAX_CALL_SECONDS): number {
  const cap = Math.min(maxSeconds, MAX_CALL_SECONDS);
  return Math.max(0, Math.min(Math.floor(seconds), cap));
}

/**
 * Seeded fake dialler. Outcome mix: answered 60%, busy 15%, no_answer 20%, failed 5%.
 * Answered calls last 20 to 400 seconds (before the cap); busy/no_answer/failed last 0.
 */
export class FakeDialler {
  private readonly next: () => number;

  constructor(seed: number = DIALLER_SEED) {
    this.next = mulberry32(seed);
  }

  dial(maxSeconds: number = MAX_CALL_SECONDS): FakeDialResult {
    const r = this.next();
    if (r < 0.6) {
      const raw = 20 + Math.floor(this.next() * 381); // 20..400 inclusive
      return { outcome: 'answered', durationSeconds: capCallDuration(raw, maxSeconds) };
    }
    if (r < 0.75) {
      return { outcome: 'busy', durationSeconds: 0 };
    }
    if (r < 0.95) {
      return { outcome: 'no_answer', durationSeconds: 0 };
    }
    return { outcome: 'failed', durationSeconds: 0 };
  }
}
