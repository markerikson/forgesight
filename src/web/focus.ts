import type { RoundEntry, SubjectKind, ViewEvent } from "../core/index.ts";
import { isAfter } from "../core/pipeline/time.ts";

/**
 * One line of a round in "new only" mode. `full` renders the entry as today; `context` marks an
 * old comment kept open because it has new replies. `header` is an old comment folded to one
 * line; for a discussion thread with nothing new, `replies` holds the thread's replies, which
 * open with it. `folded` is a run of old entries shown as "N earlier comments".
 */
export type FocusItem =
  | { kind: "full"; entry: RoundEntry; context: boolean }
  | { kind: "header"; event: ViewEvent; replies: RoundEntry[] }
  | { kind: "folded"; id: string; entries: RoundEntry[]; comments: number; others: number; replies: boolean };

export interface FocusInput {
  kind: SubjectKind;
  entries: readonly RoundEntry[];
  /** Comment id of a discussion's chosen answer, which stays open. */
  answerId: string | null;
}

/** Old replies in a run of at least this many fold to one line. */
const REPLY_FOLD_MIN = 4;
/** Old comments in a run of at least this many fold to one line. */
const FLAT_FOLD_MIN = 2;

export function entryId(entry: RoundEntry): string {
  return entry.type === "event" ? entry.event.id : (entry.group.items[0]?.id ?? entry.group.summary);
}

export function isNewEntry(entry: RoundEntry): boolean {
  return entry.type === "event" ? entry.event.isNew : entry.group.isNew;
}

/** A comment or review with a body: the entries that fold to a one-line header. */
export function hasBody(entry: RoundEntry): entry is { type: "event"; event: ViewEvent } {
  if (entry.type !== "event" || entry.event.level !== "show") return false;
  return Boolean(entry.event.body ?? entry.event.data.firstComment?.body);
}

function isReply(entry: RoundEntry): boolean {
  if (entry.type === "event") return entry.event.data.replyTo !== undefined;
  return entry.group.items.length > 0 && entry.group.items.every((item) => item.data.replyTo !== undefined);
}

/** An old comment whose body changed after the last visit. New comments need no extra marker. */
export function editedSinceVisit(event: ViewEvent, lastVisitAt: string | null): boolean {
  const editedAt = event.data.editedAt;
  return !event.isNew && lastVisitAt !== null && editedAt !== undefined && isAfter(editedAt, lastVisitAt);
}

/** True when "new only" mode would fold something in these entries. */
export function canFocus(entries: readonly RoundEntry[], lastVisitAt: string | null): boolean {
  if (lastVisitAt === null) return false;
  return entries.some(isNewEntry) && entries.some((entry) => !isNewEntry(entry) && hasBody(entry));
}

/**
 * Index of the entry the "Last visit" line goes before: the first new entry, when old entries
 * come before it. -1 when there is no such boundary. Discussions are in thread order rather than
 * time order, so a single line cannot mark the boundary there.
 */
export function lastVisitIndex(kind: SubjectKind, entries: readonly RoundEntry[]): number {
  if (kind === "discussion") return -1;
  const index = entries.findIndex(isNewEntry);
  return index > 0 ? index : -1;
}

/** New comments in display order: the targets of the jump keys. */
export function newCommentCount(entries: readonly RoundEntry[]): number {
  return entries.filter((entry) => isNewEntry(entry) && hasBody(entry)).length;
}

function oldItem(entry: RoundEntry): FocusItem {
  return hasBody(entry) ? { kind: "header", event: entry.event, replies: [] } : { kind: "full", entry, context: false };
}

/**
 * Folds the old entries between kept ones. The old comment right before a kept entry stays as a
 * header, so a new comment keeps the one it answers in view.
 */
function foldOld(entries: readonly RoundEntry[], keep: (entry: RoundEntry) => boolean, min: number, replies: boolean): FocusItem[] {
  const items: FocusItem[] = [];
  let run: RoundEntry[] = [];
  const flush = (beforeKept: boolean) => {
    if (run.length === 0) return;
    const last = run[run.length - 1];
    const tail = beforeKept && last !== undefined && hasBody(last) ? run.pop() : undefined;
    const comments = run.filter(hasBody).length;
    const first = run[0];
    if (first && comments >= min) {
      items.push({ kind: "folded", id: entryId(first), entries: run, comments, others: run.length - comments, replies });
    } else {
      items.push(...run.map(oldItem));
    }
    if (tail) items.push(oldItem(tail));
    run = [];
  };
  for (const entry of entries) {
    if (keep(entry)) {
      flush(true);
      items.push({ kind: "full", entry, context: false });
    } else {
      run.push(entry);
    }
  }
  flush(false);
  return items;
}

/** Splits thread-ordered discussion entries into threads: a top-level entry and its replies. */
function threads(entries: readonly RoundEntry[]): RoundEntry[][] {
  const result: RoundEntry[][] = [];
  for (const entry of entries) {
    const current = result[result.length - 1];
    if (current && isReply(entry)) current.push(entry);
    else result.push([entry]);
  }
  return result;
}

/** A round's entries as "new only" mode shows them. */
export function focusEntries({ kind, entries, answerId }: FocusInput): FocusItem[] {
  const keep = (entry: RoundEntry) =>
    isNewEntry(entry) || (answerId !== null && entry.type === "event" && entry.event.id === answerId);
  if (kind !== "discussion") return foldOld(entries, keep, FLAT_FOLD_MIN, false);

  const items: FocusItem[] = [];
  for (const [top, ...replies] of threads(entries)) {
    if (!top) continue;
    if (!keep(top) && hasBody(top) && !replies.some(keep)) {
      items.push({ kind: "header", event: top.event, replies });
      continue;
    }
    items.push({ kind: "full", entry: top, context: !keep(top) && hasBody(top) });
    items.push(...foldOld(replies, keep, REPLY_FOLD_MIN, true));
  }
  return items;
}
