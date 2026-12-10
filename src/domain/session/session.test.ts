import type { Account, AccountId, CharacterId, CorrelationId, SessionId } from '@openv/contracts';
import { describe, expect, it } from 'vitest';
import { TeardownRegistry } from '../teardown/registry.ts';
import { cleanPlayerName, readPlayerIds } from './identifiers.ts';
import { canTransition, SessionRegistry } from './registry.ts';

const account = (id: number): Account => ({ id: id as AccountId, license: `license:${id}`, name: `P${id}` });
const sid = (s: string) => s as SessionId;
const cid = 'C' as CorrelationId;

describe('readPlayerIds', () => {
  it('needs a license, drops IPs and junk, and de-duplicates', () => {
    expect(readPlayerIds(['steam:1', 'ip:1.2.3.4'], [])).toBeNull();
    expect(
      readPlayerIds(
        ['license:abc', 'ip:1.2.3.4', 'discord:9', 'discord:9', 'bad id', 42],
        ['3:aa', '', 'x'.repeat(200), '3:aa'],
      ),
    ).toEqual({ license: 'license:abc', identifiers: ['license:abc', 'discord:9'], tokens: ['3:aa'] });
  });

  it('cleans player names', () => {
    expect(cleanPlayerName('  Bob\u0007 ')).toBe('Bob');
    expect(cleanPlayerName('')).toBe('Unknown');
    expect(cleanPlayerName('x'.repeat(80))).toHaveLength(64);
  });
});

describe('SessionRegistry', () => {
  it('binds and clears a character only from selection', () => {
    const registry = new SessionRegistry();
    registry.start({ sessionId: sid('B'), source: 2, account: account(2), startedAt: 0, correlationId: cid });
    expect(registry.bind(sid('B'), 7 as CharacterId)).toBe(false);
    expect(registry.transition(sid('B'), 'selecting')).toBe(true);
    expect(registry.bind(sid('B'), 7 as CharacterId)).toBe(true);
    expect(registry.get(sid('B'))).toMatchObject({ state: 'active', characterId: 7 });
    expect(registry.bind(sid('B'), null)).toBe(true);
    expect(registry.get(sid('B'))).toMatchObject({ state: 'selecting', characterId: null });
  });

  it('follows the state machine', () => {
    expect(canTransition('connecting', 'joined')).toBe(true);
    expect(canTransition('joined', 'active')).toBe(false);
    expect(canTransition('closed', 'dropping')).toBe(false);
    const registry = new SessionRegistry();
    registry.start({ sessionId: sid('A'), source: 1, account: account(1), startedAt: 0, correlationId: cid });
    expect(registry.transition(sid('A'), 'closed')).toBe(false);
    expect(registry.transition(sid('A'), 'dropping')).toBe(true);
    expect(registry.bySourceId(1)).toBeNull();
    expect(registry.get(sid('A'))?.state).toBe('dropping');
    expect(registry.transition(sid('A'), 'closed')).toBe(true);
    expect(registry.list()).toEqual([]);
  });

  it('reports the previous session when an account connects twice', () => {
    const registry = new SessionRegistry();
    registry.start({ sessionId: sid('A'), source: 1, account: account(7), startedAt: 0, correlationId: cid });
    const second = registry.start({
      sessionId: sid('B'),
      source: 2,
      account: account(7),
      startedAt: 1,
      correlationId: cid,
    });
    expect(second.replaced?.sessionId).toBe('A');
    expect(registry.bySourceId(2)?.sessionId).toBe('B');
    // The old session drops later; it must not unlink the new one.
    registry.transition(sid('A'), 'dropping');
    registry.transition(sid('A'), 'closed');
    expect(registry.list().map((s) => s.sessionId)).toEqual(['B']);
  });

  it('replaces a stale session left on a reused source', () => {
    const registry = new SessionRegistry();
    registry.start({ sessionId: sid('A'), source: 3, account: account(1), startedAt: 0, correlationId: cid });
    registry.start({ sessionId: sid('B'), source: 3, account: account(2), startedAt: 1, correlationId: cid });
    expect(registry.list().map((s) => s.sessionId)).toEqual(['B']);
  });
});

describe('TeardownRegistry', () => {
  it('releases per resource and per session, newest first, collecting failures', async () => {
    const registry = new TeardownRegistry();
    const order: string[] = [];
    registry.track({ resource: 'a' }, 'one', () => void order.push('one'));
    registry.track({ resource: 'a', sessionId: sid('S') }, 'two', () => void order.push('two'));
    registry.track({ resource: 'a' }, 'boom', () => {
      throw new Error('nope');
    });
    registry.track({ resource: 'b' }, 'other', () => void order.push('other'));

    expect(await registry.releaseSession(sid('S'))).toEqual([]);
    expect(order).toEqual(['two']);

    const failures = await registry.releaseResource('a');
    expect(order).toEqual(['two', 'one']);
    expect(failures.map((f) => f.label)).toEqual(['boom']);
    expect(registry.counts()).toEqual(new Map([['b', 1]]));
  });

  it('lets one entry be released early, once', async () => {
    const registry = new TeardownRegistry();
    let released = 0;
    const release = registry.track({ resource: 'a' }, 'x', () => void released++);
    await release();
    await registry.releaseResource('a');
    expect(released).toBe(1);
  });
});
