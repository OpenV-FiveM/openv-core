import type { DoctorCheck, DoctorReport } from '@openv/contracts';
import { DEV_RESOURCES, TELEMETRY_CONVARS } from '@openv/contracts';
import {
  buildReport,
  checkAdapter,
  checkDiscord,
  checkRealtime,
  checkLedger,
  checkRbac,
  checkConfig,
  checkDevResources,
  checkDatabase,
  checkMigrations,
  checkSecurityConvars,
  checkTelemetry,
} from '../../../domain/doctor/checks.ts';
import { balanceMismatches, trialBalance } from '../../../runtime/db/ledger.ts';
import { probeDatabase } from '../../../runtime/db/probe.ts';
import { membersOfRole } from '../../../runtime/db/rbac.ts';
import { roleList } from '../../../runtime/rbac/rbac.ts';
import { namespaceSummary } from '../../../runtime/config/config.ts';
import { kernel } from '../../../runtime/kernel.ts';
import { discordStatus } from '../../../runtime/telemetry/discord.ts';
import { telemetryStatus } from '../../../runtime/telemetry/telemetry.ts';
import { linkStatus } from '../../../runtime/realtime/link.ts';

/** Runs every doctor check (docs/02-core-kernel-spec.md §9.1). More areas join as their subsystems land. */
export async function runDoctor(): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];

  if (kernel.state === 'failed') {
    checks.push({
      id: 'kernel.boot',
      area: 'kernel',
      status: 'FAIL',
      message: `openv-core did not finish booting: ${kernel.failure ?? 'unknown reason'}`,
      fix: 'fix the FAIL lines below, then restart openv-core',
    });
  }

  const probe = await probeDatabase(kernel.db, kernel.now);
  checks.push(
    ...checkDatabase(
      probe.ok ? probe.value : null,
      probe.ok ? null : (probe.message ?? probe.reason),
      kernel.now(),
    ),
  );
  checks.push(checkAdapter(kernel.db.health()));

  const outcomes = kernel.migrations.results();
  if (outcomes.size === 0) {
    checks.push({
      id: 'migrations.openv-core',
      area: 'migrations',
      status: 'FAIL',
      message: 'openv-core migrations have not run',
      fix: 'the database was unreachable at boot; fix it and restart openv-core',
    });
  }
  for (const [resource, outcome] of outcomes) checks.push(checkMigrations(resource, outcome));

  if (kernel.state === 'ready') {
    const trial = await trialBalance(kernel.db);
    const mismatches = await balanceMismatches(kernel.db);
    if (trial.ok && mismatches.ok) checks.push(checkLedger(trial.value, mismatches.value));
    const owners = await membersOfRole(kernel.db, 'owner');
    if (owners.ok) checks.push(checkRbac(roleList().length, owners.value.length));
    checks.push(checkConfig(namespaceSummary()));
    const production =
      GetConvar(TELEMETRY_CONVARS.environment.name, TELEMETRY_CONVARS.environment.default) === 'production';
    checks.push(
      checkDevResources(
        production,
        DEV_RESOURCES.filter((r) => GetResourceState(r) === 'started'),
      ),
    );
  }

  checks.push(checkSecurityConvars((name) => GetConvar(name, '')));
  checks.push(checkTelemetry(telemetryStatus()), checkDiscord(discordStatus()), checkRealtime(linkStatus()));

  return buildReport(checks, kernel.now());
}
