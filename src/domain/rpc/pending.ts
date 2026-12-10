import type { CallResult, RpcFailure } from '@openv/contracts';
import type { Timers } from '../db/deadline.ts';

interface Pending {
  owner: string;
  resolve: (result: CallResult) => void;
  timer: unknown;
}

/**
 * Calls waiting for the other side's reply (pattern: Framework-V `events/managers/pending.ts`). `owner` is who must
 * answer (a sessionId on the server, `server` on the client); replies from anyone else are ignored.
 */
export class PendingCalls {
  private readonly calls = new Map<number, Pending>();
  private nextId = 1;

  constructor(private readonly timers: Timers) {}

  create(owner: string, timeoutMs: number): { id: number; result: Promise<CallResult> } {
    const id = this.nextId++;
    const result = new Promise<CallResult>((resolve) => {
      const timer = this.timers.setTimeout(() => {
        this.calls.delete(id);
        resolve({ ok: false, error: 'timeout' });
      }, timeoutMs);
      this.calls.set(id, { owner, resolve, timer });
    });
    return { id, result };
  }

  /** Returns `false` when there was no such call for this owner (late, duplicate or spoofed reply). */
  settle(owner: string, id: number, result: CallResult): boolean {
    const call = this.calls.get(id);
    if (!call || call.owner !== owner) return false;
    this.calls.delete(id);
    this.timers.clearTimeout(call.timer);
    call.resolve(result);
    return true;
  }

  /** Fails every call waiting on `owner`, e.g. with `dropped` when the player leaves. */
  failOwner(owner: string, error: RpcFailure): void {
    for (const [id, call] of this.calls) {
      if (call.owner !== owner) continue;
      this.calls.delete(id);
      this.timers.clearTimeout(call.timer);
      call.resolve({ ok: false, error });
    }
  }

  get size(): number {
    return this.calls.size;
  }
}
