import { changesAfter, latestChangeSeq, oldestChangeSeq } from "../../store/views.ts";
import type { ServerCtx } from "../ctx.ts";
import { processState } from "../process-state.ts";
import { readStatus } from "./status.ts";

export const TICK_MS = 1000;
/** Status is rebuilt every this many ticks. */
export const STATUS_TICKS = 5;
/** A comment line is sent every this many ticks so proxies keep the stream open. */
export const PING_TICKS = 15;
export const RETRY_MS = 3000;

/** One open event stream. `send` throws once the stream is closed. */
export interface EventClient {
  send(text: string): void;
  /** Ends the stream so the browser reconnects. */
  close(): void;
}

interface Subscriber {
  client: EventClient;
  statusKey: string | null;
}

interface ChangeBatch {
  seq: number;
  keys: string[];
  workstreams: string[];
  digests: string[];
}

function changedEvent(batch: ChangeBatch): string {
  const data = {
    seq: batch.seq,
    keys: batch.keys,
    ...(batch.workstreams.length > 0 && { workstreams: batch.workstreams }),
    ...(batch.digests.length > 0 && { digests: batch.digests }),
  };
  return `event: changed\nid: ${batch.seq}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** Subject keys from `view` changes, workstream ids from `workstream` changes and scope keys from `digest` changes. */
function collect(changes: ReturnType<typeof changesAfter>, upTo = Infinity): Omit<ChangeBatch, "seq"> {
  const keys = new Set<string>();
  const workstreams = new Set<string>();
  const digests = new Set<string>();
  for (const c of changes) {
    if (c.seq > upTo || !c.subjectKey) continue;
    if (c.kind === "view") keys.add(c.subjectKey);
    else if (c.kind === "workstream") workstreams.add(c.subjectKey);
    else if (c.kind === "digest") digests.add(c.subjectKey);
  }
  return { keys: [...keys], workstreams: [...workstreams], digests: [...digests] };
}

function hasChanges(batch: Omit<ChangeBatch, "seq">): boolean {
  return batch.keys.length > 0 || batch.workstreams.length > 0 || batch.digests.length > 0;
}

function statusEvent(status: object): string {
  return `event: status\ndata: ${JSON.stringify(status)}\n\n`;
}

/** Status compared without `now` and the spend window start, which move on every read. */
function statusKey(status: ReturnType<typeof readStatus>): string {
  return JSON.stringify({ ...status, now: null, spend: { ...status.spend, since: null } });
}

/** Changes after `after` as the max seq read plus the distinct subject keys and workstream ids. */
function viewChanges(ctx: ServerCtx, after: number): ChangeBatch | null {
  const changes = changesAfter(ctx.db, after);
  const last = changes.at(-1);
  if (!last) return null;
  return { seq: last.seq, ...collect(changes) };
}

/**
 * Reads the change feed once per tick on the read-only connection and fans `view` changes
 * out to every open stream. The timer runs only while at least one stream is open.
 */
export class EventHub {
  readonly ctx: ServerCtx;
  private readonly subscribers = new Set<Subscriber>();
  private cursor: number;
  private ticks = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly autoTick: boolean;

  constructor(ctx: ServerCtx, opts: { autoTick?: boolean } = {}) {
    this.ctx = ctx;
    this.cursor = latestChangeSeq(ctx.db);
    this.autoTick = opts.autoTick ?? true;
  }

  get size(): number {
    return this.subscribers.size;
  }

  /**
   * Adds a stream. With a `lastEventId`, view changes after it are replayed, or `reset` is
   * sent when the feed was pruned past it. Returns the function that removes the stream.
   */
  subscribe(client: EventClient, lastEventId: string | null): () => void {
    const sub: Subscriber = { client, statusKey: null };
    // While no stream was open nothing advanced the cursor; catch up before replaying.
    if (this.subscribers.size === 0) this.cursor = latestChangeSeq(this.ctx.db);
    this.subscribers.add(sub);
    const remove = () => this.remove(sub);
    try {
      client.send(`retry: ${RETRY_MS}\nid: ${this.cursor}\n\n`);
      this.replay(sub, lastEventId);
      this.sendStatus(sub, readStatus(this.ctx));
    } catch {
      remove();
      return remove;
    }
    if (this.autoTick && !this.timer) this.timer = setInterval(() => this.tick(), TICK_MS);
    return remove;
  }

  tick(): void {
    this.ticks++;
    try {
      const batch = viewChanges(this.ctx, this.cursor);
      if (batch) {
        this.cursor = batch.seq;
        if (hasChanges(batch)) this.broadcast(changedEvent(batch));
      }
      if (this.ticks % STATUS_TICKS === 0) {
        const status = readStatus(this.ctx);
        for (const sub of [...this.subscribers]) this.deliver(sub, () => this.sendStatus(sub, status));
      }
    } catch (err) {
      // The connection was closed or the schema changed: drop every stream so clients
      // reconnect against a fresh context.
      console.warn("[events] tick failed:", err);
      this.close();
      return;
    }
    if (this.ticks % PING_TICKS === 0) this.broadcast(": ping\n\n");
  }

  /** Ends every stream and stops the timer. */
  close(): void {
    for (const sub of [...this.subscribers]) {
      this.remove(sub);
      try {
        sub.client.close();
      } catch {
        // already closed
      }
    }
  }

  private replay(sub: Subscriber, lastEventId: string | null): void {
    if (lastEventId === null || lastEventId.trim() === "") return;
    const from = Number(lastEventId);
    if (!Number.isInteger(from) || from < 0) {
      sub.client.send("event: reset\ndata: {}\n\n");
      return;
    }
    // A page render can read the feed after the last tick; the next tick broadcasts the rest.
    if (from >= this.cursor) {
      if (from > latestChangeSeq(this.ctx.db)) sub.client.send("event: reset\ndata: {}\n\n");
      return;
    }
    const oldest = oldestChangeSeq(this.ctx.db);
    if (oldest === null || from + 1 < oldest) {
      sub.client.send("event: reset\ndata: {}\n\n");
      return;
    }
    const changes = collect(changesAfter(this.ctx.db, from), this.cursor);
    if (hasChanges(changes)) sub.client.send(changedEvent({ seq: this.cursor, ...changes }));
  }

  private sendStatus(sub: Subscriber, status: ReturnType<typeof readStatus>): void {
    const key = statusKey(status);
    if (key === sub.statusKey) return;
    sub.client.send(statusEvent(status));
    sub.statusKey = key;
  }

  private broadcast(text: string): void {
    for (const sub of [...this.subscribers]) this.deliver(sub, () => sub.client.send(text));
  }

  private deliver(sub: Subscriber, send: () => void): void {
    try {
      send();
    } catch {
      this.remove(sub);
    }
  }

  private remove(sub: Subscriber): void {
    this.subscribers.delete(sub);
    if (this.subscribers.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

const state = processState("events", () => ({ hub: null as EventHub | null }));

/**
 * The process-wide hub for `ctx`. A new context (after a schema change) gets a new hub, and so
 * does a hot-reloaded copy of this module, so open streams reconnect onto the new code.
 */
export function hubFor(ctx: ServerCtx): EventHub {
  const current = state.hub;
  if (current instanceof EventHub && current.ctx === ctx) return current;
  current?.close();
  const hub = new EventHub(ctx);
  state.hub = hub;
  return hub;
}

/**
 * Opens an SSE stream on `hub` for `req`. The resume point is the `Last-Event-ID` header the
 * browser sends on its own reconnects, else `?since=`: the change seq the page was rendered at.
 */
export function eventStream(req: Request, hub: EventHub): Response {
  const resumeFrom = req.headers.get("last-event-id") ?? new URL(req.url).searchParams.get("since");
  const enc = new TextEncoder();
  let end = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let remove: (() => void) | null = null;
      let ended = false;
      const onAbort = () => end();
      end = () => {
        if (ended) return;
        ended = true;
        req.signal.removeEventListener("abort", onAbort);
        remove?.();
        try {
          controller.close();
        } catch {
          // already closed or cancelled
        }
      };
      remove = hub.subscribe(
        { send: (text) => controller.enqueue(enc.encode(text)), close: end },
        resumeFrom,
      );
      if (ended) remove();
      else if (req.signal.aborted) end();
      else req.signal.addEventListener("abort", onAbort, { once: true });
    },
    cancel() {
      end();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "X-Accel-Buffering": "no",
    },
  });
}

export async function eventsHandler(req: Request, ctx: ServerCtx): Promise<Response> {
  return eventStream(req, hubFor(ctx));
}
