import { describe, expect, it } from 'vitest';
import { CircuitBreaker, type BreakerTransition } from './breaker.ts';
import { withDeadline, type Timers } from './deadline.ts';
import { LatencyWindow } from './latency.ts';

describe('CircuitBreaker', () => {
  it('opens after the threshold, waits the cooldown, then lets one probe through', () => {
    const transitions: BreakerTransition[] = [];
    const breaker = new CircuitBreaker({ threshold: 3, cooldownMs: 1_000 }, (t) => transitions.push(t));

    for (let i = 0; i < 2; i++) breaker.recordFailure(0);
    expect(breaker.state).toBe('closed');
    breaker.recordFailure(0);
    expect(breaker.state).toBe('open');
    expect(breaker.tryAcquire(999)).toBe(false);

    expect(breaker.tryAcquire(1_000)).toBe(true);
    expect(breaker.state).toBe('half_open');
    expect(breaker.tryAcquire(1_000)).toBe(false);

    breaker.recordSuccess();
    expect(breaker.state).toBe('closed');
    expect(transitions.map((t) => t.to)).toEqual(['open', 'half_open', 'closed']);
  });

  it('re-opens if the probe fails, and success resets the failure count', () => {
    const breaker = new CircuitBreaker({ threshold: 2, cooldownMs: 10 });
    breaker.recordFailure(0);
    breaker.recordSuccess();
    breaker.recordFailure(0);
    expect(breaker.state).toBe('closed');
    breaker.recordFailure(0);
    expect(breaker.tryAcquire(10)).toBe(true);
    breaker.recordFailure(10);
    expect(breaker.state).toBe('open');
    expect(breaker.tryAcquire(19)).toBe(false);
  });
});

/** Manual timers: `fire()` runs every pending callback. */
function manualTimers() {
  const pending = new Map<number, () => void>();
  let id = 0;
  const timers: Timers = {
    setTimeout: (fn) => {
      pending.set(++id, fn);
      return id;
    },
    clearTimeout: (handle) => void pending.delete(handle as number),
  };
  return { timers, pending, fire: () => [...pending.values()].forEach((fn) => fn()) };
}

describe('withDeadline', () => {
  it('returns the value and clears the timer', async () => {
    const { timers, pending } = manualTimers();
    await expect(withDeadline(Promise.resolve(5), 100, timers)).resolves.toEqual({ kind: 'ok', value: 5 });
    expect(pending.size).toBe(0);
  });

  it('returns errors as values', async () => {
    const { timers } = manualTimers();
    const error = new Error('boom');
    await expect(withDeadline(Promise.reject(error), 100, timers)).resolves.toEqual({ kind: 'error', error });
  });

  it('times out and reports the abandoned result when it arrives late', async () => {
    const { timers, fire } = manualTimers();
    let finish!: (v: number) => void;
    const late: unknown[] = [];
    const outcome = withDeadline(new Promise<number>((r) => (finish = r)), 100, timers, (o) => late.push(o));
    fire();
    await expect(outcome).resolves.toEqual({ kind: 'timeout' });
    finish(1);
    await Promise.resolve();
    expect(late).toEqual([{ kind: 'ok' }]);
  });
});

describe('LatencyWindow', () => {
  it('computes nearest-rank percentiles over a bounded window', () => {
    const window = new LatencyWindow(4);
    expect(window.percentile(50)).toBeNull();
    for (const ms of [10, 20, 30, 40]) window.add(ms);
    expect(window.percentile(50)).toBe(20);
    expect(window.percentile(95)).toBe(40);
    window.add(100);
    expect(window.percentile(95)).toBe(100);
    expect(window.percentile(0)).toBe(20);
  });
});
