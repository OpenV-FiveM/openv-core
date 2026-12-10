import { formatReport } from '../../../domain/doctor/checks.ts';
import { withDeadline } from '../../../domain/db/deadline.ts';
import { oxmysql } from '../../../runtime/db/oxmysql.ts';
import { kernel } from '../../../runtime/kernel.ts';
import { seedSystemAccounts } from '../../../runtime/ledger/ledger.ts';
import { loadRbac } from '../../../runtime/rbac/rbac.ts';
import { loadConfig } from '../../../runtime/config/config.ts';
import { createLogger } from '../../../runtime/log.ts';
import { runDoctor } from '../../doctor/services/doctor.ts';
import { resumeSessions } from '../../session/services/sessions.ts';

const log = createLogger('boot');

function fail(reason: string): void {
  kernel.settle('failed', reason);
  log.error(`boot failed: ${reason}`);
}

/**
 * Boot order (docs/02-core-kernel-spec.md §0): oxmysql connection → schema table → kernel migrations → sessions
 * (close rows left open by a crash, adopt players already online) → doctor summary. Later steps (caches, RPC transport) join as their subsystems land.
 */
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// oxmysql can be "started" a moment before its exports exist; retry until they do (or the deadline passes).
async function waitForOxmysql(deadline: number): Promise<boolean> {
  for (;;) {
    try {
      return await oxmysql().awaitConnection();
    } catch (error) {
      if (!String(error).includes('No such export') || kernel.now() >= deadline) throw error;
      await sleep(250);
    }
  }
}

async function boot(): Promise<void> {
  log.info('starting');

  const connecting = waitForOxmysql(kernel.now() + kernel.dbConfig.connectTimeoutMs);
  const connected = await withDeadline(connecting, kernel.dbConfig.connectTimeoutMs, kernel.timers);
  if (connected.kind !== 'ok') {
    fail(
      connected.kind === 'timeout'
        ? `no database connection after ${kernel.dbConfig.connectTimeoutMs} ms`
        : `oxmysql is not available (${connected.error instanceof Error ? connected.error.message : String(connected.error)})`,
    );
  } else {
    const schema = await kernel.migrations.bootstrap();
    if (!schema.ok) fail(`cannot create ov_schema_migrations: ${schema.message ?? schema.reason}`);
    else {
      const migrated = await kernel.migrations.migrate(GetCurrentResourceName());
      if (!migrated.ok) fail(`migrations: ${migrated.reason}`);
      else if (!(await seedSystemAccounts())) fail('could not create the system ledger accounts');
      else if (!(await loadRbac())) fail('could not load permission roles');
      else if (!(await loadConfig())) fail('could not load config records');
      else {
        kernel.settle('ready');
        await resumeSessions();
      }
    }
  }

  const report = await runDoctor();
  for (const line of formatReport(report)) console.log(line);
  log.info(kernel.state === 'ready' ? 'ready' : 'NOT ready: run doctor after fixing the FAIL lines');
}

void boot().catch((error: unknown) => {
  fail(error instanceof Error ? error.message : String(error));
});
