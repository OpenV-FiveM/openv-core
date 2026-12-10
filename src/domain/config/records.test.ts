import { describe, expect, it } from 'vitest';
import { diffValues, mergeDefaults, nextVersion, overlayOf } from './records.ts';

describe('config records', () => {
  const defaults = { price: 100, limits: { min: 1, max: 9 }, tags: ['a'] };

  it('merges overlays over defaults', () => {
    expect(mergeDefaults(defaults, { limits: { max: 20 } })).toEqual({
      price: 100,
      limits: { min: 1, max: 20 },
      tags: ['a'],
    });
    expect(mergeDefaults(defaults, { tags: ['b'] })).toMatchObject({ tags: ['b'] });
    expect(mergeDefaults(undefined, { x: 1 })).toEqual({ x: 1 });
  });

  it('stores only what differs from the default', () => {
    const value = { price: 100, limits: { min: 1, max: 20 }, tags: ['a'] };
    expect(overlayOf(defaults, value)).toEqual({ limits: { max: 20 } });
    expect(mergeDefaults(defaults, overlayOf(defaults, value))).toEqual(value);
    expect(overlayOf(undefined, value)).toEqual(value);
  });

  it('diffs field by field', () => {
    expect(diffValues({ a: 1, b: { c: 2 } }, { a: 1, b: { c: 3 }, d: true })).toEqual([
      { path: 'b.c', before: 2, after: 3 },
      { path: 'd', before: undefined, after: true },
    ]);
    expect(diffValues(undefined, 5)).toEqual([{ path: '(value)', before: undefined, after: 5 }]);
  });

  it('never reuses a version', () => {
    expect(nextVersion([])).toBe(1);
    expect(nextVersion([1, 3, 2])).toBe(4);
  });
});
