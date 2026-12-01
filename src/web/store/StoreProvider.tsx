"use client";

import { type ReactNode, useEffect, useState } from "react";
import { Provider } from "react-redux";
import { createSeedQueries } from "../seed/SeedQueries.tsx";
import { api } from "./api.ts";
import { type RootState, makeStore } from "./index.ts";
import { setupTabListeners } from "./listeners.ts";
import type { AppSeedEntry } from "./seed.ts";
import { seqSeen, selectSyncSeq } from "./sync.ts";

/** Lives in the document-lifetime layout, so the store survives navigations and `router.refresh()`. */
export function StoreProvider({ children }: { children: ReactNode }) {
  const [store] = useState(makeStore);
  useEffect(() => setupTabListeners(store.dispatch), [store]);
  return <Provider store={store}>{children}</Provider>;
}

/** Optimistic updates live in the cache until their mutation settles; a seed read before them would undo them. */
function mutationPending(state: RootState): boolean {
  return Object.values(state[api.reducerPath].mutations).some((m) => m?.status === "pending");
}

export const SeedQueries = createSeedQueries<AppSeedEntry, RootState>({
  // A seed landing on an entry that is already fetching leaves that request's status alone; its result still wins.
  upsert: (entries) => api.util.upsertQueryEntries(entries, { keepRequestState: true }),
  isStale: (state, entry) =>
    mutationPending(state) || (entry.version !== undefined && entry.version < selectSyncSeq(state)),
  applied: (entries) => {
    const versions = entries.flatMap((e) => (e.version === undefined ? [] : [e.version]));
    return versions.length > 0 ? seqSeen(Math.max(...versions)) : undefined;
  },
});
