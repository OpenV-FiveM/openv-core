import { describe, expect, it } from 'vitest';
import { encodeState, StateBook } from './guard.ts';

describe('StateBook', () => {
  it('validates keys and sizes and refuses a second writer', () => {
    const book = new StateBook();
    expect(book.claim('a', 'jobs:current', 'police')).toEqual({ ok: true, value: '"police"' });
    expect(book.claim('a', 'jobs:current', 'ems').ok).toBe(true);
    expect(book.claim('b', 'jobs:current', 'x')).toMatchObject({ ok: false, reason: 'not_owner' });
    expect(book.claim('a', 'BadKey', 1)).toMatchObject({ reason: 'invalid_key' });
    expect(book.claim('a', 'jobs:big', 'x'.repeat(5_000))).toMatchObject({ reason: 'too_large' });
    book.releaseOwner('a');
    expect(book.claim('b', 'jobs:current', 'x').ok).toBe(true);
  });

  it('reports values that differ from the server write', () => {
    const book = new StateBook();
    book.remember('player:1', 'jobs:current', '"police"');
    expect(book.check('player:1', 'jobs:current', 'police')).toBeNull();
    expect(book.check('player:1', 'jobs:current', 'admin')).toBe('"police"');
    expect(book.check('player:1', 'jobs:other', 'x')).toBeNull();
    book.remember('player:1', 'jobs:cleared', 'null');
    expect(book.check('player:1', 'jobs:cleared', undefined)).toBeNull();
    book.forgetBag('player:1');
    expect(book.check('player:1', 'jobs:current', 'admin')).toBeNull();
  });

  it('encodes undefined as null and refuses cycles', () => {
    expect(encodeState(undefined)).toBe('null');
    const c: Record<string, unknown> = {};
    c.c = c;
    expect(encodeState(c)).toBeNull();
  });
});
