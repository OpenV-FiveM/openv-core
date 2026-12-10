import { describe, expect, it } from 'vitest';
import { KeyedLock } from './locks.ts';

const tick = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('KeyedLock', () => {
  it('runs work on shared keys one at a time and in order', async () => {
    const lock = new KeyedLock();
    const log: string[] = [];
    let inside = 0;
    let most = 0;
    const job = (name: string, keys: number[]) =>
      lock.run(keys, async () => {
        inside++;
        most = Math.max(most, inside);
        log.push(`start ${name}`);
        await tick();
        log.push(`end ${name}`);
        inside--;
      });
    await Promise.all([job('a', [1, 2]), job('b', [2, 1]), job('c', [2, 3])]);
    expect(most).toBe(1);
    expect(log).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
    expect(lock.busy).toBe(0);
  });

  it('lets unrelated keys run together and survives a failure', async () => {
    const lock = new KeyedLock();
    let inside = 0;
    let most = 0;
    const job = (keys: number[]) =>
      lock.run(keys, async () => {
        inside++;
        most = Math.max(most, inside);
        await tick();
        inside--;
      });
    await Promise.all([job([1]), job([2]), job([3])]);
    expect(most).toBe(3);
    await expect(lock.run([1], async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await expect(lock.run([1], async () => 'ok')).resolves.toBe('ok');
  });
});
