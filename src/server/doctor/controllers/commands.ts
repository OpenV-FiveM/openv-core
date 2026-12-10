import { KERNEL_COMMANDS } from '@openv/contracts';
import { formatReport } from '../../../domain/doctor/checks.ts';
import { createLogger } from '../../../runtime/log.ts';
import { runDoctor } from '../services/doctor.ts';

const log = createLogger('doctor');

/** `openv:doctor [--json]`: server console only in Phase 1 (staff access arrives with RBAC storage). */
RegisterCommand(
  KERNEL_COMMANDS.doctor,
  (source: number, args: string[]) => {
    if (source !== 0) return;
    void runDoctor().then(
      (report) => {
        if (args.includes('--json')) console.log(JSON.stringify(report, null, 2));
        else for (const line of formatReport(report)) console.log(line);
        return undefined;
      },
      (error: unknown) => log.error('doctor crashed', { error }),
    );
  },
  true,
);
