import { deny } from "@timber-js/app/server";
import { loadShell } from "#src/server/shell.ts";
import { InboxApp } from "#src/web/InboxApp.tsx";
import { inboxSearchParams, toUrlState } from "#src/web/search-params.ts";

export default async function Page() {
  const shell = await loadShell(toUrlState(inboxSearchParams.get()));
  if (!shell.ready) deny(503, { dangerouslyPassData: { message: shell.message } });
  return (
    <main>
      <InboxApp initial={shell} />
    </main>
  );
}
