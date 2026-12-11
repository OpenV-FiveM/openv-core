import { parseDuration } from '@openv/shared';
import { describe, expect, it } from 'vitest';
import { banDuration, banMessage } from './bans.ts';

describe('bans', () => {
  it('words the message for permanent and timed bans', () => {
    expect(banMessage({ id: 4, reason: 'cheating', expiresAt: null })).toContain('permanent');
    expect(banMessage({ id: 4, reason: 'x', expiresAt: Date.UTC(2027, 0, 2, 3, 4) })).toContain(
      'ends 2027-01-02 03:04 UTC',
    );
  });

  it('reads perm and durations', () => {
    expect(banDuration('perm', parseDuration)).toBeNull();
    expect(banDuration('7d', parseDuration)).toBe(7 * 86_400_000);
    expect(banDuration('soon', parseDuration)).toBeUndefined();
  });
});
