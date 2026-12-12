import { CHARACTER_EVENTS } from '@openv/contracts';
import { registerEvent } from '../rpc/client.ts';
import { setFocus } from './focus.ts';

// Pattern: Framework-V `fv-core/src/client/characters/services/view.ts`. The server decides where and as what; this
// only loads the model and hides the world loading behind a fade.

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const end = GetGameTimer() + timeoutMs;
  while (!check()) {
    if (GetGameTimer() > end) return false;
    await wait(0);
  }
  return true;
}

async function fadeOut(ms: number): Promise<void> {
  if (IsScreenFadedOut()) return;
  DoScreenFadeOut(ms);
  await waitFor(IsScreenFadedOut, ms + 1000);
}

/** Hidden and frozen behind a black screen while a character is picked. */
async function showSelection(): Promise<void> {
  ShutdownLoadingScreen();
  ShutdownLoadingScreenNui();
  await fadeOut(250);
  const ped = PlayerPedId();
  FreezeEntityPosition(ped, true);
  SetEntityVisible(ped, false, false);
  SetPlayerInvincible(PlayerId(), true);
  console.log('[characters] pick a character (F8: char list, char play <id>)');
}

async function loadModel(model: string): Promise<number | null> {
  const hash = GetHashKey(model);
  if (!IsModelInCdimage(hash)) return null;
  RequestModel(hash);
  return (await waitFor(() => HasModelLoaded(hash), 10_000)) ? hash : null;
}

interface SpawnRequest {
  x: number;
  y: number;
  z: number;
  heading: number;
  model: string;
  health: number;
  armour: number;
}

/** Model, position and collision first, then fade in. */
async function spawnAt(r: SpawnRequest): Promise<void> {
  await fadeOut(500);
  const hash = await loadModel(r.model);
  if (hash === null) console.log(`[characters] could not load model ${r.model}`);
  else {
    SetPlayerModel(PlayerId(), hash);
    SetModelAsNoLongerNeeded(hash);
  }
  let ped = PlayerPedId();
  SetPedDefaultComponentVariation(ped);
  RequestCollisionAtCoord(r.x, r.y, r.z);
  NetworkResurrectLocalPlayer(r.x, r.y, r.z, r.heading, 0, false);
  ped = PlayerPedId();
  SetEntityCoordsNoOffset(ped, r.x, r.y, r.z, false, false, false);
  SetEntityHeading(ped, r.heading);
  FreezeEntityPosition(ped, true);
  ClearPedTasksImmediately(ped);
  // Always the current ped: another resource may change the model while this waits.
  if (!(await waitFor(() => HasCollisionLoadedAroundEntity(PlayerPedId()), 10_000)))
    console.log('[characters] collision did not load in time; spawning anyway');
  ped = PlayerPedId();
  SetEntityHealth(ped, r.health);
  SetPedArmour(ped, r.armour);
  SetEntityVisible(ped, true, false);
  SetPlayerInvincible(PlayerId(), false);
  FreezeEntityPosition(ped, false);
  ShutdownLoadingScreen();
  ShutdownLoadingScreenNui();
  DoScreenFadeIn(500);
}

registerEvent(CHARACTER_EVENTS.selecting, () => {
  setFocus(null);
  return showSelection();
});
registerEvent(CHARACTER_EVENTS.spawnAt, (request) => {
  setFocus(null);
  return spawnAt(request);
});

// The server sends `selecting` as the player joins, possibly before this script ran; start hidden either way.
void showSelection();

registerEvent(CHARACTER_EVENTS.afkWarning, ({ seconds }) =>
  console.log(
    `[characters] you will be kicked in ${Math.round(seconds / 60)} minutes unless you pick a character`,
  ),
);
