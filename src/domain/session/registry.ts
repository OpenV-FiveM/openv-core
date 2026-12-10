import type { Account, CharacterId, CorrelationId, Session, SessionId, SessionState } from '@openv/contracts';

/** Allowed moves (docs/02-core-kernel-spec.md §1.2). Any state may drop; `closed` is final. */
const NEXT: Record<SessionState, readonly SessionState[]> = {
  connecting: ['joined', 'dropping'],
  joined: ['selecting', 'dropping'],
  selecting: ['active', 'dropping'],
  active: ['selecting', 'dropping'],
  dropping: ['closed'],
  closed: [],
};

export const canTransition = (from: SessionState, to: SessionState): boolean => NEXT[from].includes(to);

export interface StartResult {
  session: Session;
  /** The same account's previous session, which the caller must drop ("a second connection drops the first"). */
  replaced: Session | null;
}

/**
 * In-memory registry of live sessions. Pure: ids and time are passed in. Keyed by `sessionId`; `source` is only an
 * index for the network boundary and is removed as soon as the player drops, because FXServer reuses it.
 */
export class SessionRegistry {
  private readonly sessions = new Map<SessionId, Session>();
  private readonly bySource = new Map<number, SessionId>();
  private readonly byAccount = new Map<number, SessionId>();

  start(input: {
    sessionId: SessionId;
    source: number;
    account: Account;
    startedAt: number;
    correlationId: CorrelationId;
  }): StartResult {
    const previousId = this.byAccount.get(input.account.id);
    const previous = previousId ? (this.sessions.get(previousId) ?? null) : null;
    const replaced = previous && previous.source !== input.source ? previous : null;

    const stale = this.bySource.get(input.source);
    if (stale) this.forget(stale);

    const session: Session = {
      sessionId: input.sessionId,
      source: input.source,
      account: input.account,
      characterId: null,
      state: 'joined',
      startedAt: input.startedAt,
      correlationId: input.correlationId,
    };
    this.sessions.set(session.sessionId, session);
    this.bySource.set(session.source, session.sessionId);
    this.byAccount.set(input.account.id, session.sessionId);
    return { session, replaced };
  }

  /** Moves a session; returns `false` (and changes nothing) for a move the state machine does not allow. */
  transition(sessionId: SessionId, to: SessionState): boolean {
    const session = this.sessions.get(sessionId);
    if (!session || !canTransition(session.state, to)) return false;
    session.state = to;
    if (to === 'dropping') this.bySource.delete(session.source);
    if (to === 'closed') this.forget(sessionId);
    return true;
  }

  /** Binds a character (`selecting → active`) or clears it (`active → selecting`). */
  bind(sessionId: SessionId, characterId: CharacterId | null): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    if (!this.transition(sessionId, characterId === null ? 'selecting' : 'active')) return false;
    session.characterId = characterId;
    return true;
  }

  bySourceId(source: number): Session | null {
    const id = this.bySource.get(source);
    return id ? (this.sessions.get(id) ?? null) : null;
  }

  get(sessionId: SessionId): Session | null {
    return this.sessions.get(sessionId) ?? null;
  }

  /** Every session not yet closed, oldest first. */
  list(): Session[] {
    return [...this.sessions.values()].sort((a, b) => a.startedAt - b.startedAt);
  }

  private forget(sessionId: SessionId): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    if (this.bySource.get(session.source) === sessionId) this.bySource.delete(session.source);
    if (this.byAccount.get(session.account.id) === sessionId) this.byAccount.delete(session.account.id);
  }
}
