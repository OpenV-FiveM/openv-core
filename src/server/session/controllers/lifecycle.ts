import { sdkInstances } from '../../api/instances.ts';
import type { Account, CorrelationId } from '@openv/contracts';
import { withDeadline } from '../../../domain/db/deadline.ts';
import { readPlayerIds } from '../../../domain/session/identifiers.ts';
import { banCheck, NOT_WHITELISTED, whitelistAllows } from '../../../runtime/access/access.ts';
import { queueJoined, rememberDisconnect, waitInQueue } from '../../../runtime/access/queue.ts';
import { onServerEvent } from '../../../runtime/events.ts';
import { kernel } from '../../../runtime/kernel.ts';
import { createLogger } from '../../../runtime/log.ts';
import {
  closeAllSessions,
  endSession,
  loadAccount,
  startSession,
  type Position,
} from '../services/sessions.ts';

const log = createLogger('session');
const SELF = GetCurrentResourceName();

/** How long a connecting player waits for openv-core to finish booting before being turned away. */
const BOOT_WAIT_MS = 30_000;
/** Accounts loaded at connect, waiting for `playerJoining`; forgotten if the player never arrives. */
const PENDING_TTL_MS = 5 * 60_000;

const Messages = {
  checking: 'Checking your account…',
  starting: 'This server is still starting up. Please try again in a minute.',
  noLicense: 'Your Rockstar license could not be read. Make sure FiveM is signed in, then reconnect.',
  failed: 'Your account could not be loaded right now. Please try again in a moment.',
  joinFailed: 'Your account could not be loaded. Please reconnect.',
};

const pending = new Map<number, { account: Account; correlationId: CorrelationId; at: number }>();

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function kernelReady(): Promise<boolean> {
  const outcome = await withDeadline(kernel.ready, BOOT_WAIT_MS, kernel.timers);
  return outcome.kind === 'ok' && outcome.value;
}

onServerEvent('playerConnecting', (tempSource, name, deferrals) => {
  deferrals.defer();
  const correlationId = kernel.newId() as CorrelationId;
  void (async () => {
    // FXServer ignores deferral updates sent in the same tick as defer() (Framework-V connect.ts).
    await wait(100);
    deferrals.update(Messages.checking);
    if (!(await kernelReady())) return deferrals.done(Messages.starting);

    const ids = readPlayerIds(getPlayerIdentifiers(tempSource), getPlayerTokens(tempSource));
    if (ids) {
      const banned = await banCheck(ids, name, correlationId);
      if (banned === 'unavailable') return deferrals.done(Messages.failed);
      if (banned !== null) return deferrals.done(banned);
    }

    const account = await loadAccount(tempSource, name, correlationId);
    if (!account) {
      const hasLicense = getPlayerIdentifiers(tempSource).some((id) => id.startsWith('license:'));
      log.warn('connection refused', {
        reason: hasLicense ? 'account_unavailable' : 'no_license',
        correlationId,
      });
      return deferrals.done(hasLicense ? Messages.failed : Messages.noLicense);
    }
    if (ids && !(await whitelistAllows(account.id, ids, name, correlationId)))
      return deferrals.done(NOT_WHITELISTED);
    if (!(await waitInQueue(tempSource, account.id, name, deferrals))) return;
    pending.set(tempSource, { account, correlationId, at: kernel.now() });
    deferrals.done();
  })().catch((error: unknown) => {
    log.error('connection check crashed', { error, correlationId });
    deferrals.done(Messages.failed);
  });
});

onServerEvent('playerJoining', async (source, oldSource) => {
  queueJoined(oldSource);
  const waiting = pending.get(oldSource);
  pending.delete(oldSource);
  if (!(await kernelReady())) return DropPlayer(String(source), Messages.starting);

  const correlationId = waiting?.correlationId ?? (kernel.newId() as CorrelationId);
  // No pending entry: the player connected while openv-core was restarting.
  const account =
    waiting?.account ?? (await loadAccount(source, GetPlayerName(String(source)) ?? '', correlationId));
  if (!account) return DropPlayer(String(source), Messages.joinFailed);
  await startSession(source, account, correlationId);
});

/** Where the player was when they left, or `null` if unknown (Framework-V identity/controllers/lifecycle.ts). */
function lastPosition(source: number): Position | null {
  const ped = GetPlayerPed(String(source));
  if (!ped || !DoesEntityExist(ped)) return null;
  const [x = 0, y = 0, z = 0] = GetEntityCoords(ped);
  if (x === 0 && y === 0) return null;
  const round = (n: number) => Math.round(n * 100) / 100;
  return { x: round(x), y: round(y), z: round(z) };
}

onServerEvent('playerDropped', async (source, reason) => {
  const session = kernel.sessions.bySourceId(source);
  if (!session) return;
  rememberDisconnect(session.account.id);
  await endSession(session.sessionId, 'dropped', reason, lastPosition(source));
});

onServerEvent('onResourceStop', async (resource) => {
  if (resource === SELF) return closeAllSessions();
  if (!sdkInstances.stopped(resource)) return;
  const failures = await kernel.teardown.releaseResource(resource);
  for (const failure of failures) {
    log.error('teardown failed', {
      resource,
      label: failure.label,
      sessionId: failure.sessionId,
      error: failure.error,
    });
  }
});

// Forget connect results for players who never finished joining.
const sweep = setInterval(() => {
  const cutoff = kernel.now() - PENDING_TTL_MS;
  for (const [tempSource, entry] of pending) if (entry.at < cutoff) pending.delete(tempSource);
}, 60_000);
kernel.teardown.track({ resource: SELF }, 'session: pending sweep', () => clearInterval(sweep));
