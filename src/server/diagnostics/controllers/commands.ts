import { KERNEL_COMMANDS, ULID_PATTERN } from '@openv/contracts';
import { consoleCommand } from '../../../runtime/commands.ts';
import { bundleContent, listBundles } from '../../../runtime/db/support.ts';
import { kernel } from '../../../runtime/kernel.ts';
import { createBundle } from '../services/bundle.ts';

const USAGE = ['support-bundle [--with-config]', 'support-bundle list', 'support-bundle show <id>'];

consoleCommand(KERNEL_COMMANDS.supportBundle, async (args: string[]) => {
  const [verb, id] = args;
  if (verb === 'list') {
    const rows = await listBundles(kernel.db);
    if (!rows.ok) return console.log(`failed: ${rows.reason}`);
    if (rows.value.length === 0) return console.log('(no bundles)');
    for (const b of rows.value) {
      console.log(
        `${b.id}  ${new Date(b.createdAt).toISOString()}  ${Math.ceil(b.sizeBytes / 1024)} KB${b.withConfig ? '  with config' : ''}`,
      );
    }
    return;
  }
  if (verb === 'show') {
    if (!id || !ULID_PATTERN.test(id)) return console.log(USAGE[2]);
    const content = await bundleContent(kernel.db, id);
    if (!content.ok) return console.log(`failed: ${content.reason}`);
    return console.log(content.value ?? 'no such bundle');
  }
  if (verb !== undefined && verb !== '--with-config') {
    for (const line of USAGE) console.log(line);
    return;
  }
  const result = await createBundle(verb === '--with-config');
  if ('error' in result) return console.log(`failed: ${result.error}`);
  console.log(
    `support bundle ${result.id} (${Math.ceil(result.bytes / 1024)} KB, redacted) saved in ov_support_bundles`,
  );
  console.log(`print it with: support-bundle show ${result.id}`);
});
