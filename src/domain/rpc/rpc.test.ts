import { NET_EVENTS, rpcReplySchema, rpcRequestSchema } from '@openv/contracts';
import { describe, expect, it } from 'vitest';
import type { Timers } from '../db/deadline.ts';
import { PendingCalls } from './pending.ts';
import { isValidRateLimit, RateLimiter } from './ratelimit.ts';
import { LogThrottle, payloadSize } from './throttle.ts';
import { TimedActions } from './timed.ts';

describe('envelopes', () => {
  it('accepts well-formed requests and rejects junk', () => {
    expect(rpcRequestSchema.safeParse({ id: 1, name: 'devtest:ping', payload: { a: 1 } }).success).toBe(true);
    for (const bad of [
      null,
      {},
      { id: 0, name: 'a:b' },
      { id: 1.5, name: 'a:b' },
      { id: 1, name: 'NoColon' },
      { id: 1, name: 'a:b c' },
    ]) {
      expect(rpcRequestSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(rpcReplySchema.safeParse({ id: 2, ok: false, error: 'timeout' }).success).toBe(true);
    expect(rpcReplySchema.safeParse({ id: 2, ok: false, error: 'made_up' }).success).toBe(false);
    expect(Object.values(NET_EVENTS)).toEqual(['openv:rpc', 'openv:rpc:reply', 'openv:evt']);
  });
});

describe('RateLimiter', () => {
  it('allows a burst, then refills over time, per session and name', () => {
    const limiter = new RateLimiter();
    const limit = { perSecond: 2, burst: 3 };
    expect([1, 2, 3, 4].map(() => limiter.allow('S', 'a:b', limit, 0))).toEqual([true, true, true, false]);
    expect(limiter.allow('T', 'a:b', limit, 0)).toBe(true);
    expect(limiter.allow('S', 'a:c', limit, 0)).toBe(true);
    expect(limiter.allow('S', 'a:b', limit, 499)).toBe(false);
    expect(limiter.allow('S', 'a:b', limit, 500)).toBe(true);
    limiter.forgetSession('S');
    expect(limiter.allow('S', 'a:b', limit, 500)).toBe(true);
  });

  it('validates limits', () => {
    expect(isValidRateLimit({ perSecond: 1, burst: 1 })).toBe(true);
    expect(isValidRateLimit({ perSecond: 0, burst: 1 })).toBe(false);
    expect(isValidRateLimit({ perSecond: 1, burst: 0.5 })).toBe(false);
    expect(isValidRateLimit(null)).toBe(false);
  });
});

describe('TimedActions', () => {
  it('refuses early completion and forgets finished actions', () => {
    const timed = new TimedActions();
    expect(timed.complete('S', 'craft', 0)).toMatchObject({ ok: false, reason: 'not_started' });
    timed.start('S', 'craft', 3_000, 1_000);
    expect(timed.complete('S', 'craft', 3_999)).toMatchObject({ ok: false, reason: 'too_early' });
    expect(timed.complete('S', 'craft', 4_000)).toEqual({ ok: true, value: true });
    expect(timed.complete('S', 'craft', 5_000)).toMatchObject({ reason: 'not_started' });
    timed.start('S', 'craft', 10, 0);
    timed.forgetSession('S');
    expect(timed.complete('S', 'craft', 100)).toMatchObject({ reason: 'not_started' });
  });
});

function manualTimers() {
  const pending = new Map<number, () => void>();
  let id = 0;
  const timers: Timers = {
    setTimeout: (fn) => (pending.set(++id, fn), id),
    clearTimeout: (handle) => void pending.delete(handle as number),
  };
  return { timers, fire: () => [...pending.values()].forEach((fn) => fn()) };
}

describe('PendingCalls', () => {
  it('settles only from the right owner, times out, and fails on drop', async () => {
    const { timers, fire } = manualTimers();
    const calls = new PendingCalls(timers);
    const a = calls.create('S1', 100);
    expect(calls.settle('S2', a.id, { ok: true, data: 1 })).toBe(false);
    expect(calls.settle('S1', a.id, { ok: true, data: 1 })).toBe(true);
    await expect(a.result).resolves.toEqual({ ok: true, data: 1 });

    const b = calls.create('S1', 100);
    const c = calls.create('S2', 100);
    calls.failOwner('S1', 'dropped');
    await expect(b.result).resolves.toEqual({ ok: false, error: 'dropped' });
    fire();
    await expect(c.result).resolves.toEqual({ ok: false, error: 'timeout' });
    expect(calls.size).toBe(0);
  });
});

describe('LogThrottle and payloadSize', () => {
  it('logs once per window and reports suppressed hits', () => {
    const throttle = new LogThrottle(1_000);
    expect(throttle.hit('k', 0)).toBe(0);
    expect(throttle.hit('k', 10)).toBeNull();
    expect(throttle.hit('k', 20)).toBeNull();
    expect(throttle.hit('k', 1_000)).toBe(2);
  });

  it('measures JSON size and survives cycles', () => {
    expect(payloadSize({ a: 'xy' })).toBe(10);
    expect(payloadSize(undefined)).toBe(4);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(payloadSize(cyclic)).toBe(Number.POSITIVE_INFINITY);
  });
});
