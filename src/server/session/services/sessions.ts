import type { Account, CorrelationId, Session, SessionEndReason, SessionId } from '@openv/contracts';
import { sqlTime } from '@openv/shared';
import { cleanPlayerName, readPlayerIds } from '../../../domain/session/identifiers.ts';
import { kernel } from '../../../runtime/kernel.ts';
import { createLogger } from '../../../runtime/log.ts';
import { forgetSession } from '../../../runtime/rpc/server.ts';
import { forgetPlayerState } from '../../../runtime/state/guard.ts';
import { forgetAccount } from '../../../runtime/rbac/rbac.ts';
import { flush, record } from '../../../runtime/telemetry/telemetry.ts';
import { upsertAccount } from './accounts.ts';
import { enterSelection } from '../../../runtime/characters/play.ts';

const log = createLogger('session');

/** Shown to the player whose account connected again from somewhere else. */
const REPLACED_MESSAGE =
  'You were disconnected because your account joined the server again from another connection.';

/** Sessions dropped because the same account connected again: their end reason is `replaced`. */
const replacedSessions = new Set<SessionId>();

export interface Position {
  x: number;
  y: number;
  z: number;
}

/** Starts a session for a player who has fully joined (final `source`). */
export async function startSession(
  source: number,
  account: Account,
  correlationId: CorrelationId,
): Promise<Session> {
  const sessionId = kernel.newId() as SessionId;
  const { session, replaced } = kernel.sessions.start({
    sessionId,
    source,
    account,
    startedAt: kernel.now(),
    correlationId,
  });

  if (replaced) {
    replacedSessions.add(replaced.sessionId);
    log.warn('account joined again; dropping the older connection', {
      accountId: account.id,
      replacedSession: replaced.sessionId,
      correlationId,
    });
    DropPlayer(String(replaced.source), REPLACED_MESSAGE);
  }

  const saved = await kernel.db.insert(
    'INSERT INTO ov_sessions (id, account_id, correlation_id, name, started_at) VALUES (?, ?, ?, ?, ?)',
    [sessionId, account.id, correlationId, account.name, sqlTime(session.startedAt)],
    { correlationId },
  );
  if (!saved.ok)
    log.error('session row not saved; the session still runs', {
      sessionId,
      reason: saved.reason,
      correlationId,
    });

  log.info('session started', { sessionId, source, accountId: account.id, correlationId });
  record('session:started', {
    correlationId,
    actor: `account:${account.id}`,
    sessionId,
    data: { name: account.name },
  });
  enterSelection(source);
  return session;
}

/** Ends a session: releases everything it owned, then records how and where it ended. */
export async function endSession(
  sessionId: SessionId,
  reason: SessionEndReason,
  dropMessage: string | null,
  position: Position | null,
): Promise<void> {
  const session = kernel.sessions.get(sessionId);
  if (!session || !kernel.sessions.transition(sessionId, 'dropping')) return;
  const endReason = replacedSessions.delete(sessionId) ? 'replaced' : reason;

  forgetSession(sessionId);
  forgetPlayerState(session.source);
  forgetAccount(session.account.id);
  const failures = await kernel.teardown.releaseSession(sessionId);
  for (const failure of failures) {
    log.error('teardown failed', {
      sessionId,
      label: failure.label,
      resource: failure.resource,
      error: failure.error,
    });
  }

  const saved = await kernel.db.update(
    'UPDATE ov_sessions SET ended_at = ?, end_reason = ?, drop_message = ?, last_x = ?, last_y = ?, last_z = ? WHERE id = ?',
    [
      sqlTime(kernel.now()),
      endReason,
      dropMessage === null ? null : dropMessage.slice(0, 255),
      position?.x ?? null,
      position?.y ?? null,
      position?.z ?? null,
      sessionId,
    ],
    { correlationId: session.correlationId },
  );
  if (!saved.ok)
    log.error('session end not saved', {
      sessionId,
      reason: saved.reason,
      correlationId: session.correlationId,
    });

  kernel.sessions.transition(sessionId, 'closed');
  const minutes = Math.round((kernel.now() - session.startedAt) / 60_000);
  log.info('session ended', { sessionId, reason: endReason, minutes, correlationId: session.correlationId });
  record('session:ended', {
    correlationId: session.correlationId,
    actor: `account:${session.account.id}`,
    sessionId,
    data: { name: session.account.name, reason: endReason, minutes, dropMessage },
  });
}

/** Reads a player's identifiers (works with a connecting player's temporary id too) and loads their account. */
export async function loadAccount(
  source: number,
  name: string,
  correlationId: CorrelationId,
): Promise<Account | null> {
  const ids = readPlayerIds(getPlayerIdentifiers(source), getPlayerTokens(source));
  if (!ids) return null;
  const account = await upsertAccount(ids, cleanPlayerName(name), correlationId);
  if (!account.ok) {
    log.error('could not load account', { reason: account.reason, correlationId });
    return null;
  }
  return account.value;
}

/**
 * Runs once the kernel is ready. Rows left open by a crash or a hard stop are closed as `not_closed`, then players
 * already on the server (openv-core was restarted) get fresh sessions.
 */
export async function resumeSessions(): Promise<void> {
  const closed = await kernel.db.update(
    "UPDATE ov_sessions SET ended_at = ?, end_reason = 'not_closed' WHERE ended_at IS NULL",
    [sqlTime(kernel.now())],
  );
  if (closed.ok && closed.value > 0)
    log.warn(`closed ${closed.value} session rows left open by the last run`);

  for (const source of getPlayers().map(Number)) {
    if (kernel.sessions.bySourceId(source)) continue;
    const correlationId = kernel.newId() as CorrelationId;
    const account = await loadAccount(source, GetPlayerName(String(source)) ?? '', correlationId);
    if (account) await startSession(source, account, correlationId);
    else DropPlayer(String(source), 'Could not load your account after a server update. Please reconnect.');
  }
}

/** openv-core is stopping: record every live session as ended. Best effort; the database call may not finish. */
export async function closeAllSessions(): Promise<void> {
  await Promise.all(
    kernel.sessions.list().map((session) => endSession(session.sessionId, 'kernel_stopped', null, null)),
  );
  await flush();
}
