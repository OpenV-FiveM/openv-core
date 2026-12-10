import { KERNEL_COMMANDS, type ConfigChange, type CorrelationId } from '@openv/contracts';
import {
  diffDraft,
  discard,
  history,
  namespaceSummary,
  publish,
  publishedValues,
  rollback,
  setDraft,
} from '../../../runtime/config/config.ts';
import { kernel } from '../../../runtime/kernel.ts';
import { consoleActor } from '../../../runtime/rbac/rbac.ts';

const USAGE = [
  'config namespaces',
  'config list <namespace>',
  'config history <namespace> <key>',
  'config set <namespace> <key> <json>      edit the draft; the fields you give replace those fields',
  'config diff <namespace> <key>',
  'config publish <namespace> <key> <reason…>',
  'config discard <namespace> <key>',
  'config rollback <namespace> <key> <version> <reason…>',
];

const cid = () => kernel.newId() as CorrelationId;
const show = (v: unknown) => (v === undefined ? '(unset)' : JSON.stringify(v));
const printChanges = (changes: readonly ConfigChange[]) => {
  if (changes.length === 0) console.log('  no changes');
  for (const c of changes) console.log(`  ${c.path}: ${show(c.before)} -> ${show(c.after)}`);
};
const refused = (r: { reason: string; message?: string }) =>
  console.log(`refused: ${r.reason}${r.message ? ` (${r.message})` : ''}`);

async function run(args: string[]): Promise<void> {
  const [verb, namespace = '', key = '', ...rest] = args;
  switch (verb) {
    case 'namespaces':
      for (const n of namespaceSummary()) {
        console.log(
          `${n.namespace.padEnd(24)} ${n.published} published, ${n.defaults} defaults  (${n.permission})`,
        );
      }
      return;
    case 'list': {
      const values = publishedValues(namespace);
      if (!values.ok) return refused(values);
      if (values.value.size === 0) console.log('(nothing published)');
      for (const [k, v] of values.value) console.log(`${k.padEnd(20)} ${JSON.stringify(v)}`);
      return;
    }
    case 'history': {
      const rows = await history(namespace, key);
      if (!rows.ok) return refused(rows);
      if (rows.value.length === 0) console.log('(no versions)');
      for (const r of rows.value) {
        const when = new Date(r.publishedAt ?? r.createdAt).toISOString();
        console.log(
          `v${r.version} ${r.status.padEnd(10)} ${when} ${r.author}${r.reason ? `: ${r.reason}` : ''}`,
        );
        console.log(`    ${JSON.stringify(r.payload)}`);
      }
      return;
    }
    case 'set': {
      let patch: unknown;
      try {
        patch = JSON.parse(rest.join(' '));
      } catch {
        return console.log('the value must be JSON, e.g. {"rateBps":500}');
      }
      const result = await setDraft(consoleActor, namespace, key, patch, cid());
      if (!result.ok) return refused(result);
      console.log(`draft v${result.value.version} of ${namespace} ${key} (against published):`);
      return printChanges(result.value.changes);
    }
    case 'diff': {
      const result = await diffDraft(namespace, key);
      if (!result.ok) return refused(result);
      return printChanges(result.value);
    }
    case 'publish': {
      const result = await publish(consoleActor, namespace, key, rest.join(' '), cid());
      if (!result.ok) return refused(result);
      console.log(`published ${namespace} ${key} v${result.value.version}`);
      return printChanges(result.value.changes);
    }
    case 'discard': {
      const result = await discard(consoleActor, namespace, key, cid());
      return result.ok ? console.log(`discarded the draft of ${namespace} ${key}`) : refused(result);
    }
    case 'rollback': {
      const [version, ...reason] = rest;
      if (!version || !/^\d+$/.test(version)) break;
      const result = await rollback(consoleActor, namespace, key, Number(version), reason.join(' '), cid());
      if (!result.ok) return refused(result);
      console.log(`published ${namespace} ${key} v${result.value.version} (copy of v${version})`);
      return printChanges(result.value.changes);
    }
  }
  for (const line of USAGE) console.log(line);
}

RegisterCommand(
  KERNEL_COMMANDS.config,
  (source: number, args: string[]) => {
    if (source !== 0) return;
    run(args).catch((error: unknown) => console.error(`config: ${String(error)}`));
  },
  true,
);
