import type { RateLimit } from '@openv/contracts';

interface Bucket {
  tokens: number;
  updatedAt: number;
}

/**
 * Token buckets keyed by `<sessionId>|<name>` (docs/02-core-kernel-spec.md §7). Pure: the caller passes the clock.
 * A bucket starts full, refills continuously at `perSecond`, and never holds more than `burst`.
 */
export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  allow(sessionId: string, name: string, limit: RateLimit, now: number): boolean {
    const key = `${sessionId}|${name}`;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: limit.burst, updatedAt: now };
      this.buckets.set(key, bucket);
    } else {
      const elapsed = Math.max(0, now - bucket.updatedAt) / 1000;
      bucket.tokens = Math.min(limit.burst, bucket.tokens + elapsed * limit.perSecond);
      bucket.updatedAt = now;
    }
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  forgetSession(sessionId: string): void {
    const prefix = `${sessionId}|`;
    for (const key of this.buckets.keys()) if (key.startsWith(prefix)) this.buckets.delete(key);
  }
}

/** A sane limit: positive, finite, burst at least 1. */
export const isValidRateLimit = (limit: unknown): limit is RateLimit =>
  typeof limit === 'object' &&
  limit !== null &&
  Number.isFinite((limit as RateLimit).perSecond) &&
  (limit as RateLimit).perSecond > 0 &&
  Number.isFinite((limit as RateLimit).burst) &&
  (limit as RateLimit).burst >= 1;
