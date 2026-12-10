import { DISCORD_CHANNELS, TELEMETRY_CONVARS, type DiscordChannel } from '@openv/contracts';
import { BatchQueue } from '../../domain/telemetry/queue.ts';

// Framework-V `fv-core/src/server/logger/services/discord.ts`: one webhook convar per channel, falling back to
// `log`, posted in production only, one message every 2 s per webhook (Discord allows about 30 a minute).

const SEND_EVERY_MS = 2_000;
const MAX_WAITING = 200;
const COLOURS = { info: 3_844_857, warn: 16_776_960, error: 16_711_680 } as const;

export interface DiscordMessage {
  title: string;
  description: string;
  level?: keyof typeof COLOURS;
}

const production =
  GetConvar(TELEMETRY_CONVARS.environment.name, TELEMETRY_CONVARS.environment.default) === 'production';
const webhooks = new Map<DiscordChannel, string>();
for (const channel of DISCORD_CHANNELS) {
  const url = GetConvar(`${TELEMETRY_CONVARS.webhookPrefix.name}${channel}`, '');
  if (url.startsWith('https://')) webhooks.set(channel, url);
}

const queues = new Map<string, BatchQueue<object>>();
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export const discordStatus = () => ({
  production,
  channels: [...webhooks.keys()],
  dropped: [...queues.values()].reduce((n, q) => n + q.dropped, 0),
});

export function sendDiscord(channel: DiscordChannel, message: DiscordMessage): void {
  if (!production) return;
  const url = webhooks.get(channel) ?? webhooks.get('log');
  if (!url) return;
  let queue = queues.get(url);
  if (!queue) queues.set(url, (queue = new BatchQueue(MAX_WAITING)));
  queue.push({
    embeds: [
      {
        color: COLOURS[message.level ?? 'info'],
        title: clip(message.title, 250),
        description: clip(message.description, 4_000),
        timestamp: new Date().toISOString(),
      },
    ],
  });
}

async function post(url: string, body: object): Promise<void> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    // console, not the logger: a Discord failure must not be posted to Discord.
    if (!response.ok) console.warn(`discord: webhook refused a message (${response.status})`);
  } catch (error) {
    console.warn(`discord: could not reach a webhook (${String(error)})`);
  }
}

export const discordTimer = setInterval(() => {
  for (const [url, queue] of queues) {
    const [next] = queue.take(1);
    if (next) void post(url, next);
  }
}, SEND_EVERY_MS);
