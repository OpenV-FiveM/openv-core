import { CHARACTER_EVENTS, KERNEL_PERMISSIONS, type CorrelationId } from '@openv/contracts';
import { kernel } from '../kernel.ts';
import { check } from '../rbac/rbac.ts';
import { emitClient } from '../rpc/server.ts';
import { record } from '../telemetry/telemetry.ts';
import { characterRules } from './characters.ts';

// Idle on character selection: warned, then kicked; holders of the exempt node are skipped. Pattern: Framework-V
// `fv-core/src/server/characters/services/afk.ts`.

const KICK_MESSAGE = 'You were kicked for being idle on character selection.';
const timers = new Map<number, ReturnType<typeof setTimeout>[]>();

async function exempt(source: number): Promise<boolean> {
  const session = kernel.sessions.bySourceId(source);
  if (!session) return true;
  const decision = await check(
    { console: false, accountId: session.account.id },
    KERNEL_PERMISSIONS.characterAfkExempt.node,
  );
  return decision.allowed;
}

export async function startAfkTimer(source: number): Promise<void> {
  stopAfkTimer(source);
  const { afkKickMinutes, afkWarnMinutes } = characterRules();
  if (afkKickMinutes === 0 || (await exempt(source))) return;
  const kickMs = afkKickMinutes * 60_000;
  const warnMs = Math.min(afkWarnMinutes, afkKickMinutes) * 60_000;

  const warn = setTimeout(() => {
    const session = kernel.sessions.bySourceId(source);
    if (session)
      emitClient(CHARACTER_EVENTS.afkWarning, session.sessionId, { seconds: Math.round(warnMs / 1000) });
  }, kickMs - warnMs);

  const kick = setTimeout(async () => {
    timers.delete(source);
    // The node may have been granted while waiting.
    const session = kernel.sessions.bySourceId(source);
    if (!session || (await exempt(source))) return;
    record('characters:afkKicked', {
      correlationId: kernel.newId() as CorrelationId,
      actor: 'system:characters',
      subject: `account:${session.account.id}`,
      sessionId: session.sessionId,
      data: { minutes: afkKickMinutes },
    });
    DropPlayer(String(source), KICK_MESSAGE);
  }, kickMs);

  timers.set(source, [warn, kick]);
}

export function stopAfkTimer(source: number): void {
  for (const timer of timers.get(source) ?? []) clearTimeout(timer);
  timers.delete(source);
}
