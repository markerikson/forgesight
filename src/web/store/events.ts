import type { StatusPayload } from "../../server/handlers/status.ts";
import { api } from "./api.ts";
import type { AppStore } from "./index.ts";
import { seqSeen, selectSyncSeq } from "./sync.ts";
import { connectionChanged } from "./view.ts";

/** Changed keys arriving within this window refetch together. */
export const CHANGE_BATCH_MS = 250;
/** Wait before opening a new stream after the browser gave up on one. */
const RECONNECT_MS = 5_000;

interface ChangedEvent {
  seq: number;
  keys: string[];
  /** Workstreams whose membership, name or state changed. */
  workstreams?: string[];
  /** Digest scopes with a new digest or a failed attempt. */
  digests?: string[];
}

function parse<T>(event: MessageEvent): T | null {
  try {
    return JSON.parse(String(event.data)) as T;
  } catch {
    return null;
  }
}

/** Opens the live-update stream for this tab. Returns a function that closes it. */
export function startEvents(store: AppStore): () => void {
  if (typeof EventSource === "undefined") return () => {};
  let source: EventSource | null = null;
  let stopped = false;
  let pending = new Set<string>();
  let pendingWorkstreams = new Set<string>();
  let pendingDigests = new Set<string>();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    flushTimer = null;
    const keys = [...pending];
    const workstreams = [...pendingWorkstreams];
    const digests = [...pendingDigests];
    pending = new Set();
    pendingWorkstreams = new Set();
    pendingDigests = new Set();
    // The inbox list carries the workstream groups, so the LIST tag refreshes them too.
    store.dispatch(
      api.util.invalidateTags([
        { type: "Inbox", id: "LIST" },
        ...keys.map((key) => ({ type: "Subject" as const, id: key })),
        ...workstreams.map((id) => ({ type: "Workstream" as const, id })),
        ...digests.map((id) => ({ type: "Digest" as const, id })),
      ]),
    );
  };

  // The last change this tab has data for: the seq the server rendered the seeds at, then each
  // changed event. A new stream resumes from it, so the server replays what the tab missed.
  let cursor = selectSyncSeq(store.getState());

  const connect = () => {
    store.dispatch(connectionChanged("connecting"));
    const resume = cursor;
    const es = new EventSource(resume > 0 ? `/api/events?since=${resume}` : "/api/events");
    source = es;
    es.onopen = () => {
      store.dispatch(connectionChanged("open"));
      // Without a resume point nothing is replayed, so refetch what the stream would have reported.
      if (resume === 0) store.dispatch(api.util.invalidateTags(["Inbox", "Subject", "Workstream", "Status", "Digest"]));
    };
    es.onerror = () => {
      if (es.readyState !== EventSource.CLOSED) {
        store.dispatch(connectionChanged("connecting"));
        return;
      }
      store.dispatch(connectionChanged("closed"));
      if (!stopped) reconnectTimer = setTimeout(connect, RECONNECT_MS);
    };
    es.addEventListener("changed", (event) => {
      const data = parse<ChangedEvent>(event);
      if (data && data.seq > cursor) {
        cursor = data.seq;
        store.dispatch(seqSeen(data.seq));
      }
      for (const key of data?.keys ?? []) pending.add(key);
      for (const id of data?.workstreams ?? []) pendingWorkstreams.add(id);
      for (const id of data?.digests ?? []) pendingDigests.add(id);
      flushTimer ??= setTimeout(flush, CHANGE_BATCH_MS);
    });
    es.addEventListener("status", (event) => {
      const status = parse<StatusPayload>(event);
      if (status) store.dispatch(api.util.upsertQueryData("getStatus", undefined, status));
    });
    es.addEventListener("reset", () => {
      store.dispatch(api.util.invalidateTags(["Inbox", "Subject", "Workstream", "Status", "Digest"]));
    });
  };

  connect();
  return () => {
    stopped = true;
    source?.close();
    if (flushTimer) clearTimeout(flushTimer);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    store.dispatch(connectionChanged("closed"));
  };
}
