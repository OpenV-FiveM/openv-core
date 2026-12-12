import {
  CHARACTER_EVENTS,
  CHARACTER_STATE_KEY,
  KERNEL_CONFIG_NAMESPACES,
  KERNEL_PERMISSIONS,
  SPAWN_POINT_DEFAULTS,
  spawnPointRecordSchema,
  spawnPointSchema,
  type Character,
  type CharacterFailure,
  type CharacterId,
  type CorrelationId,
  type LogoutReason,
  type PrincipalId,
  type Result,
  type SpawnPoint,
  type SpawnPointRecord,
} from '@openv/contracts';
import { err, ok } from '@openv/shared';
import {
  findOwnedCharacter,
  loadPlayState,
  markPlayed,
  savePlayState,
  type StoredCharacter,
} from '../db/characters.ts';
import { registerNamespace } from '../config/config.ts';
import { collectHook, runHook } from '../hooks/hooks.ts';
import { kernel } from '../kernel.ts';
import { createLogger } from '../log.ts';
import { createBucket, movePlayer } from '../routing/routing.ts';
import { emitClient } from '../rpc/server.ts';
import { setState } from '../state/guard.ts';
import { record } from '../telemetry/telemetry.ts';
import { startAfkTimer, stopAfkTimer } from './afk.ts';
import { characterRules } from './characters.ts';

// docs/reference/characters.md. Pattern: Framework-V `fv-core/src/server/characters/services/play.ts`.

const log = createLogger('characters');
const SELF = GetCurrentResourceName();
const ACTOR: PrincipalId = 'system:characters';
const MODELS = { male: 'mp_m_freemode_01', female: 'mp_f_freemode_01' } as const;

let defaultSpawns: SpawnPoint[] = [];

registerNamespace<SpawnPointRecord>({
  namespace: KERNEL_CONFIG_NAMESPACES.spawnPoints,
  schema: spawnPointRecordSchema,
  schemaVersion: 1,
  permission: KERNEL_PERMISSIONS.characterSpawnsPublish.node,
  defaults: SPAWN_POINT_DEFAULTS,
  validate: (key) => (/^[a-z0-9_]{1,32}$/.test(key) && key !== 'last' ? [] : ['the key must not be "last"']),
  apply(values) {
    defaultSpawns = [...values]
      .filter(([, p]) => p.enabled)
      .map(([id, p]) => ({ id, label: p.label, x: p.x, y: p.y, z: p.z, heading: p.heading }));
  },
});

interface Active {
  character: Character;
  /** `false` between selecting and spawning. */
  spawned: boolean;
  /** Offered on select; spawning must pick one. */
  spawnPoints: SpawnPoint[];
}

const active = new Map<number, Active>();
const selecting = new Set<number>();

const asCharacter = (c: StoredCharacter): Character => ({
  id: c.id,
  accountId: c.accountId,
  stateId: c.stateId,
  firstName: c.firstName,
  lastName: c.lastName,
  dob: c.dob,
  gender: c.gender,
  lastPlayedAt: c.lastPlayedAt,
});

export const playingOf = (source: number): Character | null => {
  const entry = active.get(source);
  return entry?.spawned ? entry.character : null;
};

export const isActiveCharacter = (characterId: number): boolean =>
  [...active.values()].some((e) => e.character.id === characterId);

export function sourceOfStateId(stateId: number): number | null {
  for (const [source, e] of active) if (e.spawned && e.character.stateId === stateId) return source;
  return null;
}

export const playing = (): { source: number; character: Character }[] =>
  [...active].filter(([, e]) => e.spawned).map(([source, e]) => ({ source, character: e.character }));

/** Each player picks a character alone in a private bucket, hidden behind a black screen. */
export function enterSelection(source: number): void {
  const session = kernel.sessions.bySourceId(source);
  if (!session || selecting.has(source)) return;
  if (session.state !== 'selecting') kernel.sessions.bind(session.sessionId, null);
  selecting.add(source);
  const bucket = createBucket(SELF, { label: `select:${source}`, autoRelease: true });
  movePlayer(ACTOR, source, bucket, session.correlationId);
  emitClient(CHARACTER_EVENTS.selecting, session.sessionId, null);
  void startAfkTimer(source);
}

function leaveSelection(source: number): void {
  if (!selecting.delete(source)) return;
  stopAfkTimer(source);
  // Leaving empties the bucket, which releases it.
  movePlayer(ACTOR, source, 0);
}

const isSpawnPoint = (value: unknown): value is SpawnPoint => spawnPointSchema.safeParse(value).success;

/**
 * A restriction from another system (jail, hospital) wins outright; a character who logged out dead may only return
 * where they died; otherwise last location, the default spawns and any extras.
 */
async function spawnPointsFor(source: number, character: Character, last: SpawnPoint | null, health: number) {
  const overrides = await collectHook(SELF, 'characters:spawnOverride', [source, character]);
  for (const override of overrides.ok ? overrides.value : []) {
    const points = Array.isArray(override) ? override.filter(isSpawnPoint) : [];
    if (points.length > 0) return points;
  }
  // GTA's player peds are dead at 100 health or less.
  if (last && health <= 100) return [last];

  const points: SpawnPoint[] = [];
  if (last && characterRules().lastLocation) points.push(last);
  points.push(...defaultSpawns);
  const extras = await collectHook(SELF, 'characters:spawnPoints', [source, character]);
  for (const extra of (extras.ok ? extras.value : []).flat()) if (isSpawnPoint(extra)) points.push(extra);
  const seen = new Set<string>();
  return points.filter((p) => !seen.has(p.id) && seen.add(p.id));
}

export async function select(
  source: number,
  accountId: number,
  id: number,
): Promise<Result<SpawnPoint[], CharacterFailure>> {
  if (active.get(source)?.spawned) return err('already_playing');
  const found = await findOwnedCharacter(kernel.db, accountId, id);
  if (!found.ok) return err('unavailable');
  if (!found.value) return err('not_found');
  const character = asCharacter(found.value);
  const state = await loadPlayState(kernel.db, character.id);
  if (!state.ok) return err('unavailable');
  const { position, health } = state.value;
  const last = position ? { id: 'last', label: 'Last Location', ...position } : null;
  const spawnPoints = await spawnPointsFor(source, character, last, health);
  if (spawnPoints.length === 0) return err('unknown_spawn');
  active.set(source, { character, spawned: false, spawnPoints });
  const session = kernel.sessions.bySourceId(source);
  if (session) emitClient(CHARACTER_EVENTS.selected, session.sessionId, { id: character.id });
  return ok(spawnPoints);
}

/** Back to choosing a character; the scene is shown again. */
export function deselect(source: number): Result<null, CharacterFailure> {
  const entry = active.get(source);
  if (!entry) return err('not_selected');
  if (entry.spawned) return err('already_playing');
  active.delete(source);
  const session = kernel.sessions.bySourceId(source);
  if (session) emitClient(CHARACTER_EVENTS.selecting, session.sessionId, null);
  return ok(null);
}

export async function spawn(
  source: number,
  spawnPointId: string,
  correlationId: CorrelationId,
): Promise<Result<null, CharacterFailure>> {
  const entry = active.get(source);
  const session = kernel.sessions.bySourceId(source);
  if (!entry || entry.spawned || !session) return err('not_selected');
  const point = entry.spawnPoints.find((p) => p.id === spawnPointId);
  if (!point) return err('unknown_spawn');

  const { character } = entry;
  const state = await loadPlayState(kernel.db, character.id);
  if (!state.ok) return err('unavailable');
  entry.spawned = true;

  const models = await collectHook(SELF, 'characters:spawnModel', [source, character]);
  const model =
    (models.ok ? models.value : []).find(
      (m): m is string => typeof m === 'string' && /^[a-z0-9_]{1,64}$/.test(m),
    ) ?? MODELS[character.gender];

  leaveSelection(source);
  kernel.sessions.bind(session.sessionId, character.id as CharacterId);
  setState(SELF, { kind: 'player', source }, CHARACTER_STATE_KEY, {
    id: character.id,
    stateId: character.stateId,
    firstName: character.firstName,
    lastName: character.lastName,
  });
  const { health, armour } = state.value;
  emitClient(CHARACTER_EVENTS.spawnAt, session.sessionId, {
    x: point.x,
    y: point.y,
    z: point.z,
    heading: point.heading,
    model,
    // Saved health if alive (> 100), otherwise full.
    health: health > 100 ? Math.min(200, health) : 200,
    armour: Math.max(0, Math.min(100, armour)),
  });
  const played = await markPlayed(kernel.db, character.id, kernel.now());
  if (!played.ok)
    log.warn('could not mark the character played', { characterId: character.id, reason: played.reason });

  record('characters:spawned', {
    correlationId,
    actor: `account:${character.accountId}`,
    subject: `character:${character.id}`,
    sessionId: session.sessionId,
    data: { stateId: character.stateId, spawn: point.id },
  });
  await runHook(SELF, 'characters:loaded', [source, character]);
  return ok(null);
}

/** Position is only kept in the shared world: a spot inside an instance means nothing after a restart. */
async function save(source: number, entry: Active): Promise<void> {
  if (!entry.spawned) return;
  const ped = GetPlayerPed(String(source));
  if (ped && DoesEntityExist(ped)) {
    const [x = 0, y = 0, z = 0] = GetEntityCoords(ped);
    const inWorld = GetPlayerRoutingBucket(String(source)) === 0 && (x !== 0 || y !== 0);
    const round = (n: number) => Math.round(n * 100) / 100;
    const saved = await savePlayState(kernel.db, entry.character.id, {
      position: inWorld
        ? { x: round(x), y: round(y), z: round(z), heading: round(GetEntityHeading(ped)) }
        : null,
      health: GetEntityHealth(ped),
      armour: GetPedArmour(ped),
    });
    if (!saved.ok)
      log.error('character not saved', { characterId: entry.character.id, reason: saved.reason });
  }
  await runHook(SELF, 'characters:saving', [source, entry.character]);
}

export async function saveAll(): Promise<number> {
  let saved = 0;
  for (const [source, entry] of [...active]) {
    if (!entry.spawned) continue;
    await save(source, entry);
    saved += 1;
  }
  return saved;
}

/**
 * Saves and takes the character out of play; after anything but a drop or a kernel stop the player picks again.
 * `actor` is who asked: the player's account, a staff account or the console.
 */
export async function logout(
  source: number,
  reason: LogoutReason,
  actor: PrincipalId,
  correlationId: CorrelationId = kernel.newId() as CorrelationId,
): Promise<Result<null, CharacterFailure>> {
  const entry = active.get(source);
  if (!entry) return err('not_playing');
  active.delete(source);
  const session = kernel.sessions.bySourceId(source);

  if (entry.spawned) {
    await save(source, entry);
    await runHook(SELF, 'characters:loggedOut', [source, entry.character, reason]);
    record('characters:loggedOut', {
      correlationId,
      actor,
      subject: `character:${entry.character.id}`,
      sessionId: session?.sessionId ?? null,
      data: { stateId: entry.character.stateId, reason },
    });
  }

  if (reason !== 'dropped' && reason !== 'kernel_stopped' && session) {
    setState(SELF, { kind: 'player', source }, CHARACTER_STATE_KEY, null);
    enterSelection(source);
  }
  return ok(null);
}

export function forgetPlayer(source: number): void {
  selecting.delete(source);
  stopAfkTimer(source);
}
