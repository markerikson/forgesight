import { cache } from "react";
import { entryKey, isGroup, listedSection } from "../core/inbox.ts";
import { latestChangeSeq } from "../store/views.ts";
import { inboxArgFor } from "../web/store/inbox-arg.ts";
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

/** The inbox, read once per request: the layout seeds it and the page looks up the selection in it. */
const inbox = cache(async (includeHidden: boolean) => {
  await renderSeq();
  return readInbox(await getCtx(), includeHidden);
});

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
    seed("getInbox", inboxArgFor("waiting"), inbox(false), { version }),
  ];
}

/**
 * The view the URL names, with the section that lists its selection (a subject or workstream may sit in any
 * section, and its path does not say which). Null when no inbox lists the selection.
 */
async function resolveUrl(url: UrlState): Promise<UrlState | null> {
  const key = url.selectedKey;
  if (!key) return url;
  const section = listedSection((await inbox(false)).rows, key) ?? listedSection((await inbox(true)).rows, key);
  if (section === null) return null;
  return section === url.section ? url : { ...url, section };
}

/** The subject the preview loads for list key `key`: the subject itself, or a workstream's first member. */
async function previewSubject(key: string, includeHidden: boolean): Promise<string | null> {
  const group = (await inbox(includeHidden)).rows.find((entry) => isGroup(entry) && entryKey(entry) === key);
  if (!group) return key;
  if (!isGroup(group) || group.rootBody !== null) return null;
  return group.memberKeys[0] ?? null;
}

export interface UrlSeeds {
  /** The URL's view, with the section of its selection filled in. */
  url: UrlState;
  /** Needed before the list renders. */
  list: AppSeedEntry[];
  /** The selected subject, streamed after the list. */
  subject: AppSeedEntry[];
}

/**
 * Seeds that depend on the URL: the hidden section's inbox, and the subject the URL selects. Null when the URL
 * selects a subject or workstream no inbox lists.
 */
export async function urlSeeds(requested: UrlState): Promise<UrlSeeds | null> {
  const url = await resolveUrl(requested);
  if (url === null) return null;
  const version = await renderSeq();
  const ctx = await getCtx();
  const includeHidden = url.section === "hidden";
  const list = includeHidden ? [seed("getInbox", inboxArgFor("hidden"), inbox(true), { version })] : [];
  const key = url.selectedKey ? await previewSubject(url.selectedKey, includeHidden) : null;
  const subject = key ? [seed("getSubject", key, read(() => readSubject(ctx, key) ?? undefined), { version })] : [];
  return { url, list, subject };
}
