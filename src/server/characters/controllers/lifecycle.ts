import { onServerEvent } from '../../../runtime/events.ts';
import { characterRules } from '../../../runtime/characters/characters.ts';
import { forgetPlayer, logout, playing, saveAll } from '../../../runtime/characters/play.ts';
import { createLogger } from '../../../runtime/log.ts';

const log = createLogger('characters');
const SELF = GetCurrentResourceName();

onServerEvent('playerDropped', async (source) => {
  forgetPlayer(source);
  await logout(source, 'dropped', 'system:characters');
});

// Best effort: the database may not finish before the resource is gone.
onServerEvent('onResourceStop', async (resource) => {
  if (resource !== SELF) return;
  for (const { source } of playing()) await logout(source, 'kernel_stopped', 'system:characters');
});

/** Re-reads the interval each time, so a published change applies from the next save. */
function scheduleSave(): void {
  setTimeout(async () => {
    try {
      await saveAll();
    } catch (error) {
      log.error('periodic save failed', { error });
    }
    scheduleSave();
  }, characterRules().saveIntervalMinutes * 60_000);
}
scheduleSave();
