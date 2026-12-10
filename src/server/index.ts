// Entry file: imports only (AGENTS.md §7). Telemetry first, so every later log line reaches it.
import '../runtime/telemetry/telemetry.ts';
import './doctor/controllers/commands.ts';
import './session/controllers/commands.ts';
import './session/controllers/lifecycle.ts';
import './rpc/controllers/ping.ts';
import './telemetry/controllers/client-errors.ts';
import './telemetry/controllers/events.ts';
import './diagnostics/controllers/commands.ts';
import './diagnostics/controllers/bugs.ts';
import './state/controllers/lifecycle.ts';
import './state/controllers/commands.ts';
import './ledger/controllers/commands.ts';
import './rbac/controllers/commands.ts';
import './config/controllers/commands.ts';
import './spatial/controllers/zones.ts';
import './api/install.ts';
import './boot/controllers/boot.ts';
