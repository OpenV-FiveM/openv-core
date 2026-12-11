import { REALTIME_RPCS } from '@openv/contracts';
import { mintTicket } from '../../../runtime/realtime/link.ts';
import { registerRpc } from '../../../runtime/rpc/server.ts';

registerRpc(REALTIME_RPCS.ticket, (_input, ctx) => mintTicket(ctx.sessionId, ctx.accountId));
