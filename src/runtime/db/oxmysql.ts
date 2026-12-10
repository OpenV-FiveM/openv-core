/**
 * The upstream `overextended/oxmysql` exports OpenV uses, and nothing else (docs/01-workspace-and-tooling.md §6.1).
 * Shape verified in Framework-V `framework/packages/core-server/src/db.ts`. Only this folder may touch it.
 */
export type QueryParams = unknown[];

export interface OxMySQL {
  awaitConnection(): Promise<boolean>;
  query_async(sql: string, params?: QueryParams): Promise<unknown>;
  single_async(sql: string, params?: QueryParams): Promise<unknown>;
  scalar_async(sql: string, params?: QueryParams): Promise<unknown>;
  insert_async(sql: string, params?: QueryParams): Promise<number>;
  update_async(sql: string, params?: QueryParams): Promise<number>;
  /** Returning `false` from `fn` or throwing rolls back; resolves `true` when committed. ~30 s internal timeout. */
  startTransaction(
    fn: (query: (sql: string, params?: QueryParams) => Promise<unknown>) => unknown,
  ): Promise<boolean>;
}

/** Resolved on every call, so a restarted oxmysql is picked up. */
export const oxmysql = (): OxMySQL =>
  (globalThis as unknown as { exports: Record<string, OxMySQL> }).exports.oxmysql!;
