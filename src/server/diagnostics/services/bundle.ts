import { type CorrelationId } from '@openv/contracts';
import { redact } from '../../../domain/diagnostics/redact.ts';
import { recentEvents } from '../../../runtime/db/telemetry.ts';
import { configVersions, insertBundle, migrationState, recentErrors } from '../../../runtime/db/support.ts';
import { kernel } from '../../../runtime/kernel.ts';
import { flush, record, telemetryStatus } from '../../../runtime/telemetry/telemetry.ts';
import { runDoctor } from '../../doctor/services/doctor.ts';

const SELF = GetCurrentResourceName();
const LIMIT = 50;

export function resources() {
  const out: { name: string; state: string; version: string }[] = [];
  for (let i = 0; i < GetNumResources(); i++) {
    const name = GetResourceByFindIndex(i);
    if (!name) continue;
    out.push({ name, state: GetResourceState(name), version: GetResourceMetadata(name, 'version', 0) ?? '' });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

const value = <T>(r: { ok: true; value: T } | { ok: false; reason: string }) =>
  r.ok ? r.value : { unavailable: r.reason };

/** One redacted JSON document (docs/02-core-kernel-spec.md §9.2), stored in `ov_support_bundles`. */
export async function createBundle(
  withConfig: boolean,
): Promise<{ id: string; bytes: number } | { error: string }> {
  await flush();
  const [doctor, migrations, errors, security, config] = await Promise.all([
    runDoctor(),
    migrationState(kernel.db),
    recentErrors(kernel.db, LIMIT),
    recentEvents(kernel.db, { by: 'stream', value: 'security_telemetry' }, LIMIT),
    configVersions(kernel.db, withConfig),
  ]);
  const now = kernel.now();
  const bundle = redact({
    generatedAt: new Date(now).toISOString(),
    openv: { core: GetResourceMetadata(SELF, 'version', 0) ?? '', kernelState: kernel.state },
    resources: resources(),
    doctor,
    database: kernel.db.health(),
    telemetry: telemetryStatus(),
    sessions: kernel.sessions.list().length,
    migrations: value(migrations),
    recentErrors: value(errors),
    securityEvents: value(security),
    config: value(config),
  });
  const id = kernel.newId();
  const content = JSON.stringify(bundle, null, 2);
  const saved = await insertBundle(kernel.db, { id, createdBy: 'system:console', withConfig, content, now });
  if (!saved.ok) return { error: saved.reason };
  record('diagnostics:bundleCreated', {
    correlationId: kernel.newId() as CorrelationId,
    actor: 'system:console',
    subject: `bundle:${id}`,
    data: { withConfig, bytes: content.length },
  });
  return { id, bytes: content.length };
}
