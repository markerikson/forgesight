import { deny } from "@timber-js/app/server";
import { InboxApp } from "../web/InboxApp.tsx";
import { inboxSearchParams, toUrlState } from "../web/search-params.ts";
import { SeedQueries } from "../web/store/StoreProvider.tsx";
import { type UrlSeeds, urlSeeds } from "./shell.ts";

/**
 * The inbox page for the selection a path names (a subject key or `workstream:<id>`), or for none at `/`.
 * A path naming something no inbox lists is a 404. At `/`, an unknown old `?sel=` is dropped instead.
 */
export async function InboxPage({ selectedKey }: { selectedKey: string | null }) {
  const url = toUrlState(inboxSearchParams.get(), selectedKey);
  let seeds: UrlSeeds | null = await urlSeeds(url);
  if (seeds === null) {
    if (selectedKey !== null) deny(404);
    const { selectedKey: _dropped, ...rest } = url;
    seeds = await urlSeeds(rest);
    if (seeds === null) deny(404);
  }
  return (
    <main>
      <SeedQueries entries={seeds.list}>
        <InboxApp url={seeds.url} subject={seeds.subject} />
      </SeedQueries>
    </main>
  );
}
