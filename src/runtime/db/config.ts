import { DB_CONVARS } from '@openv/contracts';

export type DbConfig = { -readonly [K in keyof typeof DB_CONVARS]: number };

/** Reads the `openv_db_*` convars (docs/reference/convars.md). Non-positive values fall back to the default. */
export function readDbConfig(): DbConfig {
  const config = {} as DbConfig;
  for (const [key, convar] of Object.entries(DB_CONVARS) as [
    keyof DbConfig,
    (typeof DB_CONVARS)[keyof DbConfig],
  ][]) {
    const value = GetConvarInt(convar.name, convar.default);
    config[key] = value > 0 ? value : convar.default;
  }
  return config;
}
