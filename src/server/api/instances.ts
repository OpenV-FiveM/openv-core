import { InstanceTracker } from '../../domain/teardown/instances.ts';
import { kernel } from '../../runtime/kernel.ts';
import { createLogger } from '../../runtime/log.ts';

const log = createLogger('teardown');

/** Server-side SDK instances (see domain/teardown/instances.ts). */
export const sdkInstances = new InstanceTracker();

async function releasePrevious(resource: string): Promise<void> {
  const failures = await kernel.teardown.releaseResource(resource);
  for (const f of failures) log.error('teardown failed', { resource, label: f.label, error: f.error });
}

export function sdkHello(resource: string, instance: string): void {
  if (sdkInstances.hello(resource, String(instance))) void releasePrevious(resource);
}
