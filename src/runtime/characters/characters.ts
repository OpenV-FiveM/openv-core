import {
  CHARACTER_LIMIT_BYPASS,
  CHARACTER_RULE_DEFAULTS,
  CHARACTER_RULES_KEY,
  characterRulesSchema,
  KERNEL_CONFIG_NAMESPACES,
  KERNEL_PERMISSIONS,
  type CharacterFailure,
  type CharacterRules,
  type CharacterSummary,
  type CorrelationId,
  type NewCharacter,
  type Result,
  type SessionId,
} from '@openv/contracts';
import { err, ok } from '@openv/shared';
import { capitaliseName, validDob } from '../../domain/characters/rules.ts';
import { KeyedLock } from '../../domain/ledger/locks.ts';
import { insertCharacter, listCharacters, softDeleteCharacter, toSummary } from '../db/characters.ts';
import { registerNamespace } from '../config/config.ts';
import { kernel } from '../kernel.ts';
import { createLogger } from '../log.ts';
import { check } from '../rbac/rbac.ts';
import { record } from '../telemetry/telemetry.ts';

// docs/reference/characters.md. Pattern: Framework-V `fv-core/src/server/characters/services/play.ts`.

const log = createLogger('characters');
let rules: CharacterRules = CHARACTER_RULE_DEFAULTS;

registerNamespace<CharacterRules>({
  namespace: KERNEL_CONFIG_NAMESPACES.characterRules,
  schema: characterRulesSchema,
  schemaVersion: 1,
  permission: KERNEL_PERMISSIONS.characterRulesPublish.node,
  defaults: { [CHARACTER_RULES_KEY]: CHARACTER_RULE_DEFAULTS },
  validate: (key) => (key === CHARACTER_RULES_KEY ? [] : [`the only key is "${CHARACTER_RULES_KEY}"`]),
  apply(values) {
    rules = (values.get(CHARACTER_RULES_KEY) as CharacterRules | undefined) ?? CHARACTER_RULE_DEFAULTS;
  },
});

/** One queue for every creation: the limit count and the next state id are read and used without a race. */
const creating = new KeyedLock();

export const characterRules = (): CharacterRules => rules;

export async function limitFor(accountId: number): Promise<number> {
  const bypass = await check({ console: false, accountId }, KERNEL_PERMISSIONS.characterLimitBypass.node);
  return bypass.allowed ? CHARACTER_LIMIT_BYPASS : rules.maxCharacters;
}

export async function listOwn(
  accountId: number,
): Promise<Result<{ characters: CharacterSummary[]; max: number }, CharacterFailure>> {
  const list = await listCharacters(kernel.db, accountId);
  if (!list.ok) return err('unavailable');
  return ok({ characters: list.value.map(toSummary), max: await limitFor(accountId) });
}

export async function createOwn(
  accountId: number,
  input: NewCharacter,
  correlationId: CorrelationId,
  sessionId: SessionId | null,
): Promise<Result<CharacterSummary, CharacterFailure>> {
  if (!validDob(input.dob, kernel.now(), rules.minAge, rules.maxAge)) return err('invalid_dob');
  const max = await limitFor(accountId);
  return creating.run([0], async () => {
    const existing = await listCharacters(kernel.db, accountId);
    if (!existing.ok) return err('unavailable');
    if (existing.value.length >= max) return err('limit_reached');
    const created = await insertCharacter(
      kernel.db,
      accountId,
      { ...input, firstName: capitaliseName(input.firstName), lastName: capitaliseName(input.lastName) },
      rules.stateIdStart,
      kernel.now(),
    );
    if (!created.ok) {
      log.error('could not create a character', {
        accountId,
        reason: created.reason,
        detail: created.message,
      });
      return err('unavailable');
    }
    const c = created.value;
    record('characters:created', {
      correlationId,
      actor: `account:${accountId}`,
      subject: `character:${c.id}`,
      sessionId,
      data: { stateId: c.stateId, name: `${c.firstName} ${c.lastName}` },
    });
    return ok(toSummary(c));
  });
}

export async function deleteOwn(
  accountId: number,
  id: number,
  correlationId: CorrelationId,
  sessionId: SessionId | null,
): Promise<Result<null, CharacterFailure>> {
  const deleted = await softDeleteCharacter(kernel.db, accountId, id, kernel.now());
  if (!deleted.ok) return err('unavailable');
  if (!deleted.value) return err('not_found');
  record('characters:deleted', {
    correlationId,
    actor: `account:${accountId}`,
    subject: `character:${id}`,
    sessionId,
  });
  return ok(null);
}
