import { describe, expect, it } from 'vitest';
import { atLeast, BatchQueue, encodeJson, parseLevel } from './queue.ts';

describe('BatchQueue', () => {
  it('caps, counts drops and restores failed batches in order', () => {
    const q = new BatchQueue<number>(3);
    [1, 2, 3, 4].forEach((n) => q.push(n));
    expect(q.dropped).toBe(1);
    const batch = q.take(2);
    expect(batch).toEqual([2, 3]);
    q.push(5);
    q.restore(batch);
    expect(q.take(10)).toEqual([3, 4, 5]);
    expect(q.dropped).toBe(2);
  });
});

describe('levels and JSON', () => {
  it('parses and compares levels', () => {
    expect(parseLevel(' WARN ', 'info')).toBe('warn');
    expect(parseLevel('loud', 'info')).toBe('info');
    expect(atLeast('error', 'warn')).toBe(true);
    expect(atLeast('info', 'warn')).toBe(false);
  });

  it('encodes, truncates and survives cycles', () => {
    expect(encodeJson(null, 10)).toBeNull();
    expect(encodeJson({ a: 1n, e: new Error('x') }, 100)).toBe('{"a":"1","e":"x"}');
    expect(encodeJson({ a: 'x'.repeat(50) }, 10)).toBe('{"truncated":true,"chars":58}');
    const c: Record<string, unknown> = {};
    c.c = c;
    expect(encodeJson(c, 100)).toBe('{"unserialisable":true}');
  });
});

describe('doctor telemetry checks', async () => {
  const { checkDiscord, checkTelemetry } = await import('../doctor/checks.ts');
  it('flags drops and missing webhooks', () => {
    const base = { queuedEvents: 1, queuedLogs: 0, droppedEvents: 0, droppedLogs: 0, lastFailure: null };
    expect(checkTelemetry(base).status).toBe('PASS');
    expect(checkTelemetry({ ...base, lastFailure: 'db_timeout_unknown' }).status).toBe('WARN');
    expect(checkTelemetry({ ...base, droppedLogs: 3 }).status).toBe('FAIL');
    expect(checkDiscord({ production: false, channels: [], dropped: 0 }).status).toBe('PASS');
    expect(checkDiscord({ production: true, channels: [], dropped: 0 }).status).toBe('WARN');
    expect(checkDiscord({ production: true, channels: ['log'], dropped: 0 }).status).toBe('PASS');
  });
});
