import { KERNEL_EVENTS } from '@openv/contracts';
import { setLogSink } from '../../runtime/log.ts';
import { emitServer } from '../rpc/client.ts';

// Framework-V `packages/core-client/src/logger.ts`: error lines are reported to the server, at most 5 a minute.
const PER_MINUTE = 5;
let sent = 0;
setInterval(() => (sent = 0), 60_000);

setLogSink((entry) => {
  if (entry.level !== 'error' || sent >= PER_MINUTE) return;
  sent += 1;
  const fields = entry.fields ? ` ${JSON.stringify(entry.fields)}` : '';
  emitServer(KERNEL_EVENTS.clientError, {
    scope: entry.scope.slice(0, 64),
    message: `${entry.message}${fields}`.slice(0, 2_000),
  });
});
