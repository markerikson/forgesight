"use client";

import type { UnknownAction } from "@reduxjs/toolkit";
import { type ReactNode, use } from "react";
import { useStore } from "react-redux";
import type { SeedEntry } from "./seed.ts";

/** A seed entry after its promise resolved to a value. */
export type ResolvedSeed<E extends SeedEntry> = E extends SeedEntry<infer N, infer Arg, infer Result>
  ? { endpointName: N; arg: Arg; value: Result; version?: number | undefined }
  : never;

export interface SeedQueriesOptions<E extends SeedEntry, State> {
  /** Builds the action that writes the entries, normally `(entries) => api.util.upsertQueryEntries(entries)`. */
  upsert: (entries: ResolvedSeed<E>[]) => UnknownAction;
  /** True when the store already holds data newer than this seed, so writing it would go backwards. */
  isStale?: (state: State, entry: ResolvedSeed<E>) => boolean;
  /** An extra action to dispatch after the entries are written, such as recording their version. */
  applied?: (entries: ResolvedSeed<E>[]) => UnknownAction | undefined;
}

export interface SeedQueriesProps<E extends SeedEntry> {
  entries: readonly E[];
  children?: ReactNode;
}

/** Which seed promises each store has already written, so a re-render never writes one twice. */
const appliedByStore = new WeakMap<object, WeakSet<object>>();

/**
 * Builds the client half of seeding: a component that waits for each seed promise with `use()`, writes the values
 * into the RTK Query cache once, and only then renders its children.
 *
 * The write happens during render so that the server render and the hydrating client render both see the seeded
 * cache, and the children's query hooks find the data instead of starting a fetch. Writing during render is safe
 * because `upsertQueryEntries` is an auto-batched action: the store defers notifying subscribers, so no other
 * component updates while this one renders. Any `applied` action must also be auto-batched
 * (`prepareAutoBatched`) for the same reason.
 *
 * Put a `<Suspense>` boundary around it where the page should show a fallback while the data streams in.
 */
export function createSeedQueries<E extends SeedEntry, State = unknown>(options: SeedQueriesOptions<E, State>) {
  return function SeedQueries({ entries, children }: SeedQueriesProps<E>) {
    const store = useStore();
    const values: unknown[] = [];
    for (const entry of entries) values.push(use(entry.value));

    let seen = appliedByStore.get(store);
    if (!seen) {
      seen = new WeakSet();
      appliedByStore.set(store, seen);
    }
    const fresh: ResolvedSeed<E>[] = [];
    entries.forEach((entry, i) => {
      if (seen.has(entry.value)) return;
      seen.add(entry.value);
      const value = values[i];
      if (value === undefined) return;
      const { endpointName, arg, version } = entry;
      const resolved = { endpointName, arg, value, version } as unknown as ResolvedSeed<E>;
      if (options.isStale?.(store.getState() as State, resolved)) return;
      fresh.push(resolved);
    });
    if (fresh.length > 0) {
      store.dispatch(options.upsert(fresh));
      const applied = options.applied?.(fresh);
      if (applied) store.dispatch(applied);
    }
    return children;
  };
}
