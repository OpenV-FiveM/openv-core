import { onServerEvent } from '../../../runtime/events.ts';
import { removeHooksOf } from '../../../runtime/hooks/hooks.ts';

onServerEvent('onResourceStop', (resource) => {
  removeHooksOf(resource);
});
