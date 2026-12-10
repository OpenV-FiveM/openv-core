import type { DbHealth } from '@openv/contracts';
import { describe, expect, it } from 'vitest';
import {
  buildReport,
  checkAdapter,
  checkDatabase,
  checkMigrations,
  checkSecurityConvars,
  formatReport,
} from './checks.ts';

describe('doctor', () => {
  it('checks the security convars, accepting 1/true and 0/false', () => {
    const good: Record<string, string> = {
      sv_stateBagStrictMode: '1',
      sv_protectServerEntities: 'true',
      sv_filterRequestControl: '2',
      sv_enableNetworkedSounds: 'false',
      sv_enableNetworkedScriptEntityStates: '0',
    };
    expect(checkSecurityConvars((n) => good[n] ?? '').status).toBe('PASS');
    const bad = checkSecurityConvars((n) => (n === 'sv_filterRequestControl' ? '0' : (good[n] ?? '')));
    expect(bad).toMatchObject({ status: 'WARN', fix: 'add to server.cfg: sv_filterRequestControl 2' });
    expect(checkSecurityConvars(() => '').message).toContain('sv_stateBagStrictMode (is "unset")');
  });

  it('checks the database probe', () => {
    expect(checkDatabase(null, 'db_timeout_unknown', 0)).toMatchObject([{ status: 'FAIL' }]);
    const ok = checkDatabase(
      { dbNowMs: 10_000, utcOffsetSeconds: 0, charset: 'utf8mb4', latencyMs: 3 },
      null,
      11_000,
    );
    expect(ok.map((c) => c.status)).toEqual(['PASS', 'PASS', 'PASS', 'PASS']);
    const off = checkDatabase(
      { dbNowMs: 0, utcOffsetSeconds: 3600, charset: 'latin1', latencyMs: 3 },
      null,
      60_000,
    );
    expect(off.map((c) => c.status)).toEqual(['PASS', 'WARN', 'WARN', 'WARN']);
    expect(off[2]!.message).toBe('session time zone is UTC+1h');
  });

  it('reports the adapter and migrations', () => {
    const health: DbHealth = {
      breaker: 'closed',
      p50: 2,
      p95: 9,
      queries: 10,
      timeouts: 0,
      errors: 0,
      slowQueries: 0,
      lateResults: 0,
    };
    expect(checkAdapter(health).status).toBe('PASS');
    expect(checkAdapter({ ...health, errors: 1 }).status).toBe('WARN');
    expect(checkAdapter({ ...health, breaker: 'open' }).status).toBe('FAIL');
    expect(checkMigrations('openv-core', { ok: true, applied: 1, pending: 0 }).status).toBe('PASS');
    expect(checkMigrations('openv-core', { ok: false, reason: 'x' }).status).toBe('FAIL');
  });

  it('builds and formats a report with FIX lines and a summary', () => {
    const report = buildReport(
      [
        { id: 'a', area: 'database', status: 'PASS', message: 'ok' },
        { id: 'b', area: 'convars', status: 'WARN', message: 'meh', fix: 'do x' },
      ],
      0,
    );
    expect(report.status).toBe('WARN');
    expect(formatReport(report)).toEqual([
      'PASS database   ok',
      'WARN convars    meh',
      '     FIX: do x',
      'WARN: 1 pass, 1 warn, 0 fail',
    ]);
  });
});
