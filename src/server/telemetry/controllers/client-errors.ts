import { KERNEL_EVENTS } from '@openv/contracts';
import { registerEvent } from '../../../runtime/rpc/server.ts';
import { storeLog } from '../../../runtime/telemetry/telemetry.ts';

// Framework-V `logger/controllers/client-errors.ts`: players' script errors become error log lines.
registerEvent(KERNEL_EVENTS.clientError, (payload, ctx) => {
  storeLog(
    {
      level: 'error',
      scope: `client:${payload.scope}`,
      message: payload.message,
      fields: { accountId: ctx.accountId, correlationId: ctx.correlationId },
      at: Date.now(),
    },
    ctx.sessionId,
  );
});
