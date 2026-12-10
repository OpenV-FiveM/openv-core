import { KERNEL_SERVER_EXPORTS } from '@openv/contracts';
import { serverApi } from './exports.ts';

// Every SDK call reaches openv-core here, tagged with the calling resource (Framework-V
// `fv-core/src/server/api/install.ts`); what that resource registers is released when it stops.
const register = exports as unknown as (name: string, fn: (...args: unknown[]) => unknown) => void;
const api = serverApi as unknown as Record<string, (resource: string, ...args: unknown[]) => unknown>;

for (const name of KERNEL_SERVER_EXPORTS) {
  register(name, (...args: unknown[]) => api[name]!(GetInvokingResource() || 'unknown', ...args));
}
