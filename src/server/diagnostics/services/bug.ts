import type { RequestContext } from '@openv/contracts';
import { redact } from '../../../domain/diagnostics/redact.ts';
import { insertBug } from '../../../runtime/db/bugs.ts';
import { recentEvents } from '../../../runtime/db/telemetry.ts';
import { kernel } from '../../../runtime/kernel.ts';
import { playerPosition, zonesOfPlayer } from '../../../runtime/spatial/spatial.ts';
import { flush, record } from '../../../runtime/telemetry/telemetry.ts';
import { resources } from './bundle.ts';

const RECENT = 20;

/** Stores what the server knows about the player right now (docs/02-core-kernel-spec.md §8); no IP addresses. */
export async function fileBug(description: string, ctx: RequestContext): Promise<number | null> {
  await flush();
  const at = playerPosition(ctx.source);
  const events = await recentEvents(kernel.db, { by: 'session_id', value: ctx.sessionId }, RECENT);
  const snapshot = redact({
    session: ctx.sessionId,
    account: ctx.accountId,
    character: ctx.characterId,
    position: at?.point ?? null,
    bucket: at?.bucket ?? null,
    zones: zonesOfPlayer(ctx.source),
    recentEvents: events.ok ? events.value : { unavailable: events.reason },
    resources: resources().filter((r) => r.state === 'started'),
  });
  const now = kernel.now();
  const saved = await insertBug(kernel.db, {
    sessionId: ctx.sessionId,
    accountId: ctx.accountId,
    correlationId: ctx.correlationId,
    description,
    snapshot: JSON.stringify(snapshot, null, 2),
    now,
  });
  if (!saved.ok) return null;
  record('diagnostics:bugReported', {
    correlationId: ctx.correlationId,
    actor: ctx.principal,
    subject: `bug:${saved.value}`,
    sessionId: ctx.sessionId,
    data: { length: description.length },
  });
  return saved.value;
}
