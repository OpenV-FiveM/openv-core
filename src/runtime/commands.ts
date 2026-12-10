import type { CorrelationId } from '@openv/contracts';
import { kernel } from './kernel.ts';
import { record } from './telemetry/telemetry.ts';

/**
 * A server-console command. Every use is recorded as `command:used` before it runs, as Framework-V audited every
 * command (`fv-core/src/server/chat/services/commands.ts`).
 */
export function consoleCommand(name: string, run: (args: string[]) => void | Promise<void>): void {
  RegisterCommand(
    name,
    (source: number, args: string[]) => {
      if (source !== 0) return;
      record('command:used', {
        correlationId: kernel.newId() as CorrelationId,
        actor: 'system:console',
        data: { command: name, args },
      });
      Promise.resolve()
        .then(() => run(args))
        .catch((error: unknown) => console.error(`${name}: ${String(error)}`));
    },
    true,
  );
}
