import { randomInt } from 'node:crypto';
import { createUlidFactory } from '@openv/shared';
import { SessionRegistry } from '../domain/session/registry.ts';
import { TeardownRegistry } from '../domain/teardown/registry.ts';
import { readDbConfig } from './db/config.ts';
import { DbAdapter } from './db/adapter.ts';
import { MigrationRunner } from './db/migrations.ts';
import { oxmysql } from './db/oxmysql.ts';
import { createLogger } from './log.ts';

/**
 * Kernel boot state (docs/02-core-kernel-spec.md §0). `failed` means a critical boot step failed: the doctor shows
 * FAIL and kernel APIs refuse work with `db_unavailable` instead of running against a broken database.
 */
export type KernelState = 'starting' | 'ready' | 'failed';

const now = () => Date.now();
const timers = {
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

let markReady!: (ready: boolean) => void;
/** Settles once boot finishes: `true` when the kernel is ready, `false` when boot failed. */
const ready = new Promise<boolean>((resolve) => (markReady = resolve));

const dbConfig = readDbConfig();
const db = new DbAdapter(oxmysql, dbConfig, timers, now, createLogger('db'));

export const kernel = {
  state: 'starting' as KernelState,
  /** Why boot failed, for the doctor. */
  failure: null as string | null,
  dbConfig,
  db,
  migrations: new MigrationRunner(db, createLogger('migrations'), now),
  now,
  timers,
  ready,
  /** Called once by boot. */
  settle(state: 'ready' | 'failed', failure: string | null = null): void {
    kernel.state = state;
    kernel.failure = failure;
    markReady(state === 'ready');
  },
  /** ULIDs for session and correlation ids (monotonic, cryptographic randomness). */
  newId: createUlidFactory({ now, random32: () => randomInt(32) }),
  sessions: new SessionRegistry(),
  teardown: new TeardownRegistry(),
};
