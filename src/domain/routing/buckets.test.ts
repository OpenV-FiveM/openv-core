import { describe, expect, it } from 'vitest';
import { BucketBook } from './buckets.ts';

describe('BucketBook', () => {
  it('allocates from 1000 and reuses freed ids', () => {
    const book = new BucketBook();
    expect(book.create('a', {}).id).toBe(1000);
    expect(book.create('a', {}).id).toBe(1001);
    book.release(null, 1000);
    expect(book.create('b', { label: 'apt' }).id).toBe(1000);
    expect(book.get(1000)?.label).toBe('apt');
    expect(book.isKnown(0)).toBe(true);
    expect(book.isKnown(5)).toBe(false);
  });

  it('lets only the owner release, and forgets names with the bucket', () => {
    const book = new BucketBook();
    const id = book.create('owner', {}).id;
    book.name('apartment:1', id);
    expect(book.findNamed('apartment:1')).toBe(id);
    expect(book.release('other', id)).toEqual({ ok: false, reason: 'not_owner' });
    expect(book.release('owner', id).ok).toBe(true);
    expect(book.findNamed('apartment:1')).toBeNull();
    expect(book.release('owner', id)).toEqual({ ok: false, reason: 'unknown_bucket' });
  });

  it('tracks players and reports auto-release when the last one leaves', () => {
    const book = new BucketBook();
    const id = book.create('r', { autoRelease: true }).id;
    expect(book.move(1, 0, id)).toBeNull();
    expect(book.move(2, 0, id)).toBeNull();
    expect(book.move(1, id, 0)).toBeNull();
    expect(book.forgetPlayer(2)).toEqual([id]);
    expect(book.ownedBy('r')).toEqual([id]);
  });
});
