import { describe, expect, it } from 'vitest';
import { HookRegistry } from './registry.ts';

describe('HookRegistry', () => {
  it('orders by priority, then registration', () => {
    const r = new HookRegistry<string>();
    r.add('h', 'late', 10, 'a');
    r.add('h', 'first', -5, 'b');
    r.add('h', 'second', 10, 'c');
    expect(r.handlers('h').map((e) => e.handler)).toEqual(['first', 'late', 'second']);
  });

  it('removes only your own handler, and everything of a stopped resource', () => {
    const r = new HookRegistry<string>();
    const id = r.add('h', 'x', 0, 'a');
    r.add('g', 'y', 0, 'a');
    r.add('g', 'z', 0, 'b');
    expect(r.remove(id, 'b')).toBe(false);
    expect(r.remove(id, 'a')).toBe(true);
    expect(r.removeResource('a')).toBe(1);
    expect(r.counts()).toEqual([['g', 1]]);
  });

  it('hands out a copy', () => {
    const r = new HookRegistry<string>();
    r.add('h', 'x', 0, 'a');
    const list = r.handlers('h');
    r.add('h', 'y', 0, 'a');
    expect(list).toHaveLength(1);
  });
});
