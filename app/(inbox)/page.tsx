import { urlSeeds } from "#src/server/shell.ts";
import { InboxApp } from "#src/web/InboxApp.tsx";
import { inboxSearchParams, toUrlState } from "#src/web/search-params.ts";
import { SeedQueries } from "#src/web/store/StoreProvider.tsx";

export default async function Page() {
  const url = toUrlState(inboxSearchParams.get());
  const seeds = await urlSeeds(url);
  return (
    <main>
      <SeedQueries entries={seeds.list}>
        <InboxApp url={url} subject={seeds.subject} />
      </SeedQueries>
    </main>
  );
}
