import { describe, expect, it } from 'vitest';
import { InstanceTracker } from './instances.ts';

describe('InstanceTracker', () => {
  it('releases on a plain stop', () => {
    const t = new InstanceTracker();
    expect(t.hello('mod', 'a')).toBe(false);
    expect(t.hello('mod', 'a')).toBe(false);
    expect(t.stopped('mod')).toBe(true);
    expect(t.hello('mod', 'b')).toBe(false);
  });

  it('releases the old instance at the new hello and skips the late stop', () => {
    const t = new InstanceTracker();
    t.hello('mod', 'a');
    expect(t.hello('mod', 'b')).toBe(true);
    expect(t.stopped('mod')).toBe(false);
    expect(t.stopped('mod')).toBe(true);
  });

  it('releases a resource that never used the SDK', () => {
    expect(new InstanceTracker().stopped('other')).toBe(true);
  });
});
