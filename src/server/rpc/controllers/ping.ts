import { consoleCommand } from '../../../runtime/commands.ts';
import { KERNEL_COMMANDS, KERNEL_RPCS } from '@openv/contracts';
import { kernel } from '../../../runtime/kernel.ts';
import { callClient, registerRpc } from '../../../runtime/rpc/server.ts';

registerRpc(KERNEL_RPCS.ping, (_input, ctx) => ({
  sessionId: ctx.sessionId,
  accountId: ctx.accountId,
  serverTime: kernel.now(),
}));

consoleCommand(KERNEL_COMMANDS.ping, async (args: string[]) => {
  const target = Number(args[0]);
  const session = Number.isInteger(target) ? kernel.sessions.bySourceId(target) : null;
  if (!session) return console.log(`usage: ${KERNEL_COMMANDS.ping} <source>  (see sessions)`);
  const started = kernel.now();
  const result = await callClient(KERNEL_RPCS.probe, session.sessionId, null);
  console.log(
    result.ok
      ? `ping ${target}: answered in ${kernel.now() - started} ms`
      : `ping ${target}: failed (${result.error})`,
  );
});

registerRpc(KERNEL_RPCS.permissionProbe, () => ({ allowed: true as const }));
