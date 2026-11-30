import type { Database } from "bun:sqlite";
import { configPath } from "../config/paths.ts";
import { type LoadedConfig, loadConfig } from "../config/load.ts";
import type { Config } from "../core/config.ts";
import { defaultDbPath, openDb } from "../store/db.ts";
import { assertCurrent } from "../store/schema-version.ts";
import { processState } from "./process-state.ts";

export interface ServerCtx {
  db: Database;
  config: Config;
  configError: string | null;
  now: () => Date;
  /**
   * The read-write connection, opened on first use. POST handlers call it, and the subject
   * handler uses it to queue a refetch for a subject stored without its description.
   */
  writeDb: () => Database;
}

/** The database is missing or its schema does not match this build; the worker or `db:migrate` fixes it. */
export class NotReadyError extends Error {
  override name = "NotReadyError";
}

interface CtxState {
  configPromise?: Promise<LoadedConfig>;
  ctxPromise?: Promise<ServerCtx> | undefined;
  writeDb?: Database | undefined;
}

const state = processState<CtxState>("ctx", () => ({}));

/** The user config, loaded once per process. Guards need it before the database is open. */
export function getConfig(): Promise<LoadedConfig> {
  state.configPromise ??= loadConfig(configPath());
  return state.configPromise;
}

export function openServerDb(path: string, opts: { readonly: boolean } = { readonly: true }): Database {
  let db: Database;
  try {
    db = openDb(path, opts);
  } catch (err) {
    throw new NotReadyError(
      `Cannot open ${path}: ${(err as Error).message}. Run \`bun run db:migrate\` or start the worker.`,
    );
  }
  try {
    assertCurrent(db);
  } catch (err) {
    db.close();
    throw new NotReadyError((err as Error).message);
  }
  return db;
}

/**
 * The per-process read-write connection, opened on first use. WAL mode and the busy timeout
 * let it write while the worker does; every web write is one short transaction.
 */
export function getWriteDb(): Database {
  const db = (state.writeDb ??= openServerDb(defaultDbPath(), { readonly: false }));
  try {
    assertCurrent(db);
  } catch (err) {
    db.close();
    state.writeDb = undefined;
    throw new NotReadyError((err as Error).message);
  }
  return db;
}

async function createCtx(): Promise<ServerCtx> {
  const loaded = await getConfig();
  return {
    db: openServerDb(defaultDbPath()),
    config: loaded.config,
    configError: loaded.error ?? null,
    now: () => new Date(),
    writeDb: getWriteDb,
  };
}

/**
 * The per-process server context. A failed open is not cached, so the next request
 * retries once migrations have run. The schema version is re-checked on every call
 * (one PRAGMA read), so a worker that migrates under a running web process drops the
 * cached connection instead of serving queries against the new schema.
 */
export async function getCtx(): Promise<ServerCtx> {
  if (!state.ctxPromise) {
    const pending = createCtx();
    state.ctxPromise = pending;
    pending.catch(() => {
      if (state.ctxPromise === pending) state.ctxPromise = undefined;
    });
  }
  const current = state.ctxPromise;
  const ctx = await current;
  try {
    assertCurrent(ctx.db);
  } catch (err) {
    if (state.ctxPromise === current) {
      state.ctxPromise = undefined;
      ctx.db.close();
    }
    throw new NotReadyError((err as Error).message);
  }
  return ctx;
}
