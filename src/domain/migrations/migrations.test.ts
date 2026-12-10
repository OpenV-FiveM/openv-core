import { describe, expect, it } from 'vitest';
import { parseMigrationIndex, planMigrations } from './plan.ts';
import { normaliseSql, splitStatements } from './sql.ts';

describe('splitStatements', () => {
  it('splits on semicolons outside quotes and comments', () => {
    const sql = `
      -- a comment; not a split
      make a (x DEFAULT 'a;b'); # hash comment;
      /* block; comment */ put a ("q;\\"x"), (\`t;\`);
      last 1`;
    expect(splitStatements(sql)).toEqual(["make a (x DEFAULT 'a;b')", 'put a ("q;\\"x"), (`t;`)', 'last 1']);
  });

  it('keeps "--" without a following space (it is not a comment in MariaDB)', () => {
    expect(splitStatements('a 1--1;')).toEqual(['a 1--1']);
  });

  it('normalises CRLF', () => {
    expect(normaliseSql('a\r\nb\r\n')).toBe('a\nb\n');
  });
});

describe('parseMigrationIndex', () => {
  it('accepts a sorted list and an absent index', () => {
    expect(parseMigrationIndex('["0001_a.sql","0002_b.sql"]')).toEqual({
      ok: true,
      value: ['0001_a.sql', '0002_b.sql'],
    });
    expect(parseMigrationIndex(null)).toEqual({ ok: true, value: [] });
  });

  it('rejects junk, bad names, disorder and duplicates', () => {
    for (const bad of [
      '{',
      '"x"',
      '["1_a.sql"]',
      '["0002_b.sql","0001_a.sql"]',
      '["0001_a.sql","0001_a.sql"]',
    ]) {
      expect(parseMigrationIndex(bad).ok, bad).toBe(false);
    }
  });
});

describe('planMigrations', () => {
  const files = [
    { name: '0001_a.sql', checksum: 'aa' },
    { name: '0002_b.sql', checksum: 'bb' },
  ];

  it('returns the files not yet applied', () => {
    expect(planMigrations(files, new Map())).toMatchObject({ ok: true, value: { pending: files } });
    expect(planMigrations(files, new Map([['0001_a.sql', 'aa']]))).toMatchObject({
      ok: true,
      value: { pending: [files[1]], appliedCount: 1 },
    });
  });

  it('refuses edited, vanished and out-of-order migrations', () => {
    expect(planMigrations(files, new Map([['0001_a.sql', 'zz']]))).toMatchObject({
      reason: 'checksum_drift',
    });
    expect(planMigrations(files, new Map([['0000_gone.sql', 'x']]))).toMatchObject({
      reason: 'unknown_applied',
    });
    expect(planMigrations(files, new Map([['0002_b.sql', 'bb']]))).toMatchObject({ reason: 'out_of_order' });
  });
});
