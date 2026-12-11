import { describe, expect, it } from 'vitest';
import { ConnectQueue, formatQueueTime, queueMessage } from './queue.ts';

const ticket = (key: number, accountId: number, priority = 0) => ({ key, accountId, priority, reasons: [] });
const opts = { savedPositionMs: 300_000, holdMs: 180_000 };
const all = () => true;

describe('ConnectQueue', () => {
  it('lets players straight in while there is room, counting held slots', () => {
    const q = new ConnectQueue(opts);
    expect(q.add(ticket(1, 1), 0, 2, 0)).toBe(true);
    expect(q.add(ticket(2, 2), 0, 2, 0)).toBe(true);
    expect(q.add(ticket(3, 3), 0, 2, 0)).toBe(false);
    expect(q.joined(1)).toBe(true);
    expect(q.tick(1000, 2, 1, all).admitted).toEqual([]);
  });

  it('orders by priority then arrival, and admits as room appears', () => {
    const q = new ConnectQueue(opts);
    q.add(ticket(1, 1), 0, 0, 0);
    q.add(ticket(2, 2, 50), 10, 0, 0);
    q.add(ticket(3, 3), 5, 0, 0);
    expect(q.list().map((w) => w.key)).toEqual([2, 1, 3]);
    expect(q.tick(20, 2, 0, all).admitted.map((w) => w.key)).toEqual([2, 1]);
  });

  it('forgets players who left and expired holds, and keeps their place for a while', () => {
    const q = new ConnectQueue(opts);
    q.add(ticket(9, 9), 0, 1, 0);
    q.add(ticket(1, 1), 0, 1, 0);
    q.add(ticket(2, 2), 1000, 1, 0);
    const first = q.tick(2000, 1, 0, (k) => k !== 1);
    expect(first.left.map((w) => w.key)).toEqual([1]);
    q.add(ticket(4, 1), 3000, 1, 0);
    expect(q.list()[0]).toMatchObject({ key: 4, savedPosition: true, joinedAt: 0 });
    expect(q.tick(200_000, 1, 0, all).expired).toEqual([9]);
  });

  it('words the queue message', () => {
    expect(formatQueueTime(0)).toBe('1 minute');
    expect(formatQueueTime(3_780_000)).toBe('1 hour 3 minutes');
    const w = {
      ...ticket(1, 1, 50),
      reasons: ['Crash priority +50'],
      joinedAt: 0,
      startedAt: 0,
      savedPosition: true,
    };
    const text = queueMessage(2, 7, w, 120_000);
    expect(text).toContain('2 of 7');
    expect(text).toContain('Crash priority +50');
    expect(text).toContain('saved place');
  });
});
