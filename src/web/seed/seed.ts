/**
 * Server half of seeding RTK Query caches from React Server Components.
 *
 * A server component calls `seed(endpointName, arg, promise)` for each query it can answer, and passes the entries to
 * a client `<SeedQueries>` (see `SeedQueries.tsx`). The promise crosses the RSC boundary unresolved, so the server can
 * stream the shell first and the data when it is ready. This file only imports the api's type, so a server component
 * can use it without pulling the RTK Query React runtime into the server graph.
 */

interface AnyApi {
  endpoints: Record<string, { Types: unknown }>;
}

type QueryTypes<A extends AnyApi, N extends keyof A["endpoints"]> = A["endpoints"][N]["Types"];

/** Endpoints that are plain queries: the ones `api.util.upsertQueryEntries` accepts. */
export type QueryEndpointName<A extends AnyApi> = {
  [N in keyof A["endpoints"]]: QueryTypes<A, N> extends { QueryDefinition: unknown } ? N : never;
}[keyof A["endpoints"]] &
  string;

export type SeedArg<A extends AnyApi, N extends QueryEndpointName<A>> = QueryTypes<A, N> extends { QueryArg: infer Arg }
  ? Arg
  : never;

export type SeedResult<A extends AnyApi, N extends QueryEndpointName<A>> = QueryTypes<A, N> extends {
  ResultType: infer R;
}
  ? R
  : never;

export interface SeedEntry<N extends string = string, Arg = unknown, Result = unknown> {
  endpointName: N;
  arg: Arg;
  /** Resolves to the cache value, or to `undefined` when the server has nothing to seed. */
  value: Promise<Result | undefined>;
  /**
   * Where the server read this data in a monotonic change feed. The client skips a seed older than data it already
   * holds, which matters when a later render (such as `router.refresh()`) resends the same seeds.
   */
  version?: number | undefined;
}

export type SeedEntryFor<A extends AnyApi> = {
  [N in QueryEndpointName<A>]: SeedEntry<N, SeedArg<A, N>, SeedResult<A, N>>;
}[QueryEndpointName<A>];

export interface SeedOptions {
  version?: number | undefined;
}

/** `const seed = createSeed<typeof api>()`, with `import type { api }` so only the types cross into server code. */
export function createSeed<A extends AnyApi>() {
  return function seed<N extends QueryEndpointName<A>>(
    endpointName: N,
    arg: SeedArg<A, N>,
    value: Promise<SeedResult<A, N> | undefined>,
    options: SeedOptions = {},
  ): SeedEntry<N, SeedArg<A, N>, SeedResult<A, N>> {
    return { endpointName, arg, value, version: options.version };
  };
}
