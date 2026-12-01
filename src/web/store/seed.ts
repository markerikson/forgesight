import { createSeed, type SeedEntryFor } from "../seed/seed.ts";
import type { api } from "./api.ts";

/** Server components build cache seeds with this; see `SeedQueries.tsx` for the client half. */
export const seed = createSeed<typeof api>();

export type AppSeedEntry = SeedEntryFor<typeof api>;
