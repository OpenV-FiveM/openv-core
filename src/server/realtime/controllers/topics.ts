import { REALTIME_DOCTOR_EVERY_MS, type DoctorReport, type TelemetryEventName } from '@openv/contracts';
import { publish, wants } from '../../../runtime/realtime/link.ts';
import { onRecord } from '../../../runtime/telemetry/telemetry.ts';
import { kernel } from '../../../runtime/kernel.ts';
import { runDoctor } from '../../doctor/services/doctor.ts';

// docs/reference/realtime.md#topics: what feeds the `sessions` and `doctor` topics.

const SELF = GetCurrentResourceName();

const CHANGES: Partial<Record<TelemetryEventName, 'joined' | 'left' | 'character'>> = {
  'session:started': 'joined',
  'session:ended': 'left',
  'characters:spawned': 'character',
  'characters:loggedOut': 'character',
  'characters:afkKicked': 'character',
};

const unlisten = onRecord((event) => {
  const change = CHANGES[event.name];
  if (change) publish('sessions', { change });
});

let last = '';
let running = false;
const statuses = (r: DoctorReport) => `${r.status}|${r.checks.map((c) => `${c.id}:${c.status}`).join(',')}`;

async function watchDoctor(): Promise<void> {
  if (running || !wants('doctor')) {
    if (!wants('doctor')) last = '';
    return;
  }
  running = true;
  try {
    const report = await runDoctor();
    const now = statuses(report);
    if (last && now !== last) publish('doctor', report);
    last = now;
  } finally {
    running = false;
  }
}

const timer = setInterval(() => void watchDoctor(), REALTIME_DOCTOR_EVERY_MS);
kernel.teardown.track({ resource: SELF }, 'realtime: topics', () => {
  unlisten();
  clearInterval(timer);
});
