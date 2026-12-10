import { KERNEL_COMMANDS } from '@openv/contracts';
import { kernel } from '../../../runtime/kernel.ts';

/** `openv:sessions`: lists live sessions. Server console only in Phase 1. */
RegisterCommand(
  KERNEL_COMMANDS.sessions,
  (source: number) => {
    if (source !== 0) return;
    const sessions = kernel.sessions.list();
    if (sessions.length === 0) {
      console.log('no live sessions');
      return;
    }
    console.log('source  account  state     minutes  session                     name');
    for (const s of sessions) {
      const minutes = Math.floor((kernel.now() - s.startedAt) / 60_000);
      console.log(
        `${String(s.source).padEnd(7)} ${String(s.account.id).padEnd(8)} ${s.state.padEnd(9)} ${String(minutes).padEnd(8)} ${s.sessionId}  ${s.account.name}`,
      );
    }
    console.log(`${sessions.length} live session${sessions.length === 1 ? '' : 's'}`);
  },
  true,
);
