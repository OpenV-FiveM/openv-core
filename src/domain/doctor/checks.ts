import type { DbHealth, DoctorCheck, DoctorReport, DoctorStatus } from '@openv/contracts';

/**
 * Recommended server-authoritative network convars (docs/02-core-kernel-spec.md §6; values from Framework-V's
 * `server-data/server.cfg.example`). The doctor WARNs when one differs.
 */
export const SECURITY_CONVARS: readonly { name: string; expected: string }[] = [
  { name: 'sv_stateBagStrictMode', expected: 'true' },
  { name: 'sv_protectServerEntities', expected: 'true' },
  { name: 'sv_filterRequestControl', expected: '2' },
  { name: 'sv_enableNetworkedSounds', expected: 'false' },
  { name: 'sv_enableNetworkedScriptEntityStates', expected: 'false' },
];

const normalise = (value: string): string => {
  const v = value.trim().toLowerCase();
  if (v === '1' || v === 'true') return 'true';
  if (v === '0' || v === 'false') return 'false';
  return v;
};

/** `read(name)` returns the convar's value, or '' when unset. */
export function checkSecurityConvars(read: (name: string) => string): DoctorCheck {
  const wrong = SECURITY_CONVARS.filter((c) => normalise(read(c.name)) !== c.expected);
  if (wrong.length === 0) {
    return {
      id: 'convars.security',
      area: 'convars',
      status: 'PASS',
      message: 'server-authoritative network convars set',
    };
  }
  return {
    id: 'convars.security',
    area: 'convars',
    status: 'WARN',
    message: `not set as recommended: ${wrong.map((c) => `${c.name} (is "${read(c.name) || 'unset'}")`).join(', ')}`,
    fix: `add to server.cfg: ${wrong.map((c) => `${c.name} ${c.expected}`).join('; ')}`,
  };
}

export interface DatabaseProbe {
  /** Database `NOW()` as epoch ms. */
  dbNowMs: number;
  /** Seconds between the session's `NOW()` and `UTC_TIMESTAMP()`: 0 when the session time zone is UTC. */
  utcOffsetSeconds: number;
  /** `@@character_set_database`. */
  charset: string;
  /** Round trip of the probe query. */
  latencyMs: number;
}

export const MAX_CLOCK_SKEW_MS = 2_000;

export function checkDatabase(
  probe: DatabaseProbe | null,
  failure: string | null,
  serverNowMs: number,
): DoctorCheck[] {
  if (!probe) {
    return [
      {
        id: 'database.connection',
        area: 'database',
        status: 'FAIL',
        message: `cannot query the database (${failure ?? 'unknown error'})`,
        fix: 'check that oxmysql is started and mysql_connection_string in server.cfg points at a running MariaDB',
      },
    ];
  }

  const checks: DoctorCheck[] = [
    {
      id: 'database.connection',
      area: 'database',
      status: 'PASS',
      message: `connected, probe ${probe.latencyMs} ms`,
    },
  ];

  const skew = Math.abs(probe.dbNowMs - serverNowMs);
  checks.push(
    skew <= MAX_CLOCK_SKEW_MS
      ? { id: 'database.clock', area: 'database', status: 'PASS', message: `clocks agree (${skew} ms apart)` }
      : {
          id: 'database.clock',
          area: 'database',
          status: 'WARN',
          message: `server and database clocks are ${Math.round(skew / 1000)} s apart`,
          fix: 'sync both machines with NTP; OpenV stores server-clock UTC times',
        },
  );

  checks.push(
    probe.utcOffsetSeconds === 0
      ? { id: 'database.timezone', area: 'database', status: 'PASS', message: 'session time zone is UTC' }
      : {
          id: 'database.timezone',
          area: 'database',
          status: 'WARN',
          message: `session time zone is UTC${probe.utcOffsetSeconds >= 0 ? '+' : ''}${probe.utcOffsetSeconds / 3600}h`,
          fix: "set default-time-zone = '+00:00' in the MariaDB config (OpenV writes UTC; this only affects manual queries)",
        },
  );

  checks.push(
    probe.charset.toLowerCase().startsWith('utf8mb4')
      ? { id: 'database.charset', area: 'database', status: 'PASS', message: 'database charset is utf8mb4' }
      : {
          id: 'database.charset',
          area: 'database',
          status: 'WARN',
          message: `database charset is ${probe.charset}`,
          fix: 'ALTER DATABASE <name> CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
        },
  );

  return checks;
}

export function checkAdapter(health: DbHealth): DoctorCheck {
  if (health.breaker !== 'closed') {
    return {
      id: 'database.breaker',
      area: 'database',
      status: 'FAIL',
      message: `circuit breaker is ${health.breaker}: money transfers and publishes are refused`,
      fix: 'fix the database connection; the breaker closes by itself after a successful probe',
    };
  }
  const latency = health.p95 === null ? 'no queries yet' : `p50 ${health.p50} ms, p95 ${health.p95} ms`;
  const trouble = health.timeouts + health.errors;
  return {
    id: 'database.breaker',
    area: 'database',
    status: trouble > 0 ? 'WARN' : 'PASS',
    message: `${health.queries} queries, ${latency}, ${health.timeouts} timeouts, ${health.errors} errors, ${health.slowQueries} slow`,
    ...(trouble > 0
      ? { fix: 'see the openv-core log lines starting with "db:" for the failing statements' }
      : {}),
  };
}

export function checkMigrations(
  resource: string,
  outcome: { ok: true; applied: number; pending: number } | { ok: false; reason: string },
): DoctorCheck {
  const id = `migrations.${resource}`;
  if (!outcome.ok) {
    return {
      id,
      area: 'migrations',
      status: 'FAIL',
      message: `${resource}: ${outcome.reason}`,
      fix: 'migrations are forward-only: restore the shipped file, or add a new numbered migration instead of editing one',
    };
  }
  if (outcome.pending > 0) {
    return {
      id,
      area: 'migrations',
      status: 'FAIL',
      message: `${resource}: ${outcome.pending} pending`,
      fix: `restart ${resource} and read its log`,
    };
  }
  return {
    id,
    area: 'migrations',
    status: 'PASS',
    message: `${resource}: ${outcome.applied} applied, none pending`,
  };
}

const RANK: Record<DoctorStatus, number> = { PASS: 0, WARN: 1, FAIL: 2 };

export function buildReport(checks: DoctorCheck[], now: number): DoctorReport {
  const status = checks.reduce<DoctorStatus>(
    (worst, c) => (RANK[c.status] > RANK[worst] ? c.status : worst),
    'PASS',
  );
  return { generatedAt: now, status, checks };
}

/** Console lines: one per check, each non-PASS followed by its `FIX:` line, then a summary. */
export function formatReport(report: DoctorReport): string[] {
  const lines: string[] = [];
  for (const check of report.checks) {
    lines.push(`${check.status.padEnd(4)} ${check.area.padEnd(10)} ${check.message}`);
    if (check.status !== 'PASS' && check.fix) lines.push(`     FIX: ${check.fix}`);
  }
  const count = (s: DoctorStatus) => report.checks.filter((c) => c.status === s).length;
  lines.push(`${report.status}: ${count('PASS')} pass, ${count('WARN')} warn, ${count('FAIL')} fail`);
  return lines;
}

export interface TelemetryStatus {
  queuedEvents: number;
  queuedLogs: number;
  droppedEvents: number;
  droppedLogs: number;
  lastFailure: string | null;
}

export function checkTelemetry(status: TelemetryStatus): DoctorCheck {
  const dropped = status.droppedEvents + status.droppedLogs;
  if (dropped > 0 || status.lastFailure) {
    return {
      id: 'telemetry.storage',
      area: 'telemetry',
      status: dropped > 0 ? 'FAIL' : 'WARN',
      message: `${status.queuedEvents} events and ${status.queuedLogs} log lines waiting, ${dropped} dropped${status.lastFailure ? `, last write failed (${status.lastFailure})` : ''}`,
      fix: 'fix the database connection; waiting entries are written as soon as it recovers',
    };
  }
  return {
    id: 'telemetry.storage',
    area: 'telemetry',
    status: 'PASS',
    message: `storing events and log lines (${status.queuedEvents + status.queuedLogs} waiting)`,
  };
}

export function checkRealtime(status: { state: string; url: string; lastError: string | null }): DoctorCheck {
  const base = { id: 'realtime.link', area: 'realtime' };
  if (status.state === 'off') return { ...base, status: 'PASS', message: 'off (optional)' };
  if (status.state === 'connected') return { ...base, status: 'PASS', message: `connected to ${status.url}` };
  if (status.state === 'unsupported')
    return {
      ...base,
      status: 'WARN',
      message: 'this FXServer has no WebSocket client',
      fix: 'update FXServer, or remove openv_realtime_url to switch live updates off',
    };
  return {
    ...base,
    status: 'WARN',
    message: `can't reach ${status.url}${status.lastError ? ` (${status.lastError})` : ''}`,
    fix: 'start the sidecar (pnpm realtime) and check openv_realtime_url and openv_realtime_secret match it',
  };
}

export function checkDiscord(status: {
  production: boolean;
  channels: readonly string[];
  dropped: number;
}): DoctorCheck {
  if (!status.production) {
    return {
      id: 'telemetry.discord',
      area: 'telemetry',
      status: 'PASS',
      message: 'development: Discord posts are off',
    };
  }
  if (status.channels.length === 0) {
    return {
      id: 'telemetry.discord',
      area: 'telemetry',
      status: 'WARN',
      message: 'production, but no Discord webhooks are set',
      fix: 'add set openv_webhook_log "<url>" (and other channels) to server.cfg',
    };
  }
  return {
    id: 'telemetry.discord',
    area: 'telemetry',
    status: status.dropped > 0 ? 'WARN' : 'PASS',
    message: `posting to ${status.channels.join(', ')}${status.dropped > 0 ? `; ${status.dropped} messages dropped (too many at once)` : ''}`,
  };
}

export function checkLedger(
  trial: { total: number; accounts: number },
  mismatches: readonly { id: number; cached: number; actual: number }[],
): DoctorCheck {
  if (trial.total !== 0 || mismatches.length > 0) {
    const parts = [];
    if (trial.total !== 0) parts.push(`balances sum to ${trial.total}, not 0`);
    if (mismatches.length > 0)
      parts.push(
        `${mismatches.length} cached balances differ from their entries (accounts ${mismatches
          .slice(0, 5)
          .map((m) => m.id)
          .join(', ')})`,
      );
    return {
      id: 'ledger.balance',
      area: 'ledger',
      status: 'FAIL',
      message: parts.join('; '),
      fix: 'money was changed outside the ledger; restore from backup or post a reversal, then run ledger verify',
    };
  }
  return {
    id: 'ledger.balance',
    area: 'ledger',
    status: 'PASS',
    message: `${trial.accounts} accounts balance to 0`,
  };
}

export function checkRbac(roleCount: number, owners: number): DoctorCheck {
  if (roleCount === 0) {
    return {
      id: 'rbac.roles',
      area: 'rbac',
      status: 'FAIL',
      message: 'no permission roles are loaded',
      fix: 'restart openv-core; migration 0004 creates the starting roles',
    };
  }
  if (owners === 0) {
    return {
      id: 'rbac.roles',
      area: 'rbac',
      status: 'WARN',
      message: `${roleCount} roles, but nobody holds the owner role`,
      fix: 'join the server, then in the console: role add <your server id> owner',
    };
  }
  return {
    id: 'rbac.roles',
    area: 'rbac',
    status: 'PASS',
    message: `${roleCount} roles, ${owners} owner${owners === 1 ? '' : 's'}`,
  };
}

export function checkConfig(
  namespaces: readonly { namespace: string; published: number; invalid: number }[],
): DoctorCheck {
  const invalid = namespaces.filter((n) => n.invalid > 0);
  const published = namespaces.reduce((sum, n) => sum + n.published, 0);
  if (invalid.length > 0) {
    return {
      id: 'config.records',
      area: 'config',
      status: 'WARN',
      message: `published records skipped (schema mismatch) in ${invalid.map((n) => `${n.namespace} (${n.invalid})`).join(', ')}; their defaults apply`,
      fix: 'config history <namespace> <key>, then publish a fixed draft or roll back',
    };
  }
  return {
    id: 'config.records',
    area: 'config',
    status: 'PASS',
    message: `${namespaces.length} namespace${namespaces.length === 1 ? '' : 's'}, ${published} published record${published === 1 ? '' : 's'}`,
  };
}

export function checkDevResources(production: boolean, started: readonly string[]): DoctorCheck {
  if (started.length === 0)
    return { id: 'dev.resources', area: 'dev', status: 'PASS', message: 'no dev resources running' };
  if (production) {
    return {
      id: 'dev.resources',
      area: 'dev',
      status: 'FAIL',
      message: `${started.join(', ')} running in production`,
      fix: `remove "ensure ${started[0]}" from server.cfg; dev resources play a cheating client on purpose`,
    };
  }
  return {
    id: 'dev.resources',
    area: 'dev',
    status: 'PASS',
    message: `${started.join(', ')} running (development)`,
  };
}
