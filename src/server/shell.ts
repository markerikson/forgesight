import { cache } from "react";
import { latestChangeSeq } from "../store/views.ts";
import { type AppSeedEntry, seed } from "../web/store/seed.ts";
import type { UrlState } from "../web/store/view.ts";
import { NotReadyError, getCtx } from "./ctx.ts";
import { readInbox } from "./handlers/inbox.ts";
import { readStatus } from "./handlers/status.ts";
import { readSubject } from "./handlers/subject.ts";

/** Why the server cannot serve the inbox yet (no database, or an older schema), or null when it can. */
export async function notReadyMessage(): Promise<string | null> {
  try {
    await getCtx();
    return null;
  } catch (err) {
    if (err instanceof NotReadyError) return err.message;
    throw err;
  }
}

/**
 * The change-feed seq this request renders at, shared by the layout and the page. It is read before any data, so the
 * data is at least this new; the client skips a seed older than what it already holds and resumes the event stream
 * from it.
 */
const renderSeq = cache(async () => latestChangeSeq((await getCtx()).db));

/** SQLite reads are synchronous; wrapping them keeps the seed API the same as for a remote data source. */
function read<T>(fn: () => T): Promise<T> {
  return Promise.resolve().then(fn);
}

/** Seeds every view of the inbox needs, whatever the URL: the layout renders these once per document. */
export async function documentSeeds(): Promise<AppSeedEntry[]> {
  const version = await renderSeq();
  const ctx = await getCtx();
  return [
    seed("getStatus", undefined, read(() => readStatus(ctx)), { version }),
    seed("getInbox", { includeHidden: false }, read(() => readInbox(ctx, false)), { version }),
  ];
}

export interface UrlSeeds {
  /** Needed before the list renders. */
  list: AppSeedEntry[];
  /** The selected subject, streamed after the list. */
  subject: AppSeedEntry[];
}

/** Seeds that depend on the URL: the hidden section's inbox, and the subject the URL selects. */
export async function urlSeeds(url: UrlState): Promise<UrlSeeds> {
  const version = await renderSeq();
  const ctx = await getCtx();
  const list =
    url.section === "hidden"
      ? [seed("getInbox", { includeHidden: true }, read(() => readInbox(ctx, true)), { version })]
      : [];
  const key = url.selectedKey;
  const subject = key ? [seed("getSubject", key, read(() => readSubject(ctx, key) ?? undefined), { version })] : [];
  return { list, subject };
}
