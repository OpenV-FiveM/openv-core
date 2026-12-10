import { onServerEvent } from '../../../runtime/events.ts';
import { forgetEntityState, releaseStateOwner } from '../../../runtime/state/guard.ts';

onServerEvent('entityRemoved', (entity) => forgetEntityState(entity));
onServerEvent('onResourceStop', (resource) => releaseStateOwner(resource));
