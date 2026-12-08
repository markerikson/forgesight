import { expect, test } from "bun:test";
import type { RoundEntry, ViewEvent } from "../core/index.ts";
import { canFocus, editedSinceVisit, type FocusItem, focusEntries, newCommentCount } from "./focus.ts";

function comment(id: string, isNew: boolean, replyTo?: string): RoundEntry {
  const event: ViewEvent = {
    id,
    at: "2026-11-01T00:00:00Z",
    actor: { login: "someone", isBot: false },
    kind: "comment",
    body: `body of ${id}`,
    data: { typename: replyTo ? "DiscussionComment" : "IssueComment", ...(replyTo ? { replyTo } : {}) },
    level: "show",
    isNew,
  };
  return { type: "event", event };
}

function other(id: string, isNew: boolean): RoundEntry {
  const event: ViewEvent = { id, at: "2026-11-01T00:00:00Z", actor: null, kind: "closed", data: { typename: "ClosedEvent" }, level: "show", isNew };
  return { type: "event", event };
}

function group(id: string, isNew: boolean): RoundEntry {
  return { type: "group", group: { summary: "3 references", items: [{ ...(other(id, isNew) as { event: ViewEvent }).event, kind: "crossReference" }], isNew } };
}

/** Compact text form of the items: `full:id`, `ctx:id`, `head:id+replies`, `fold:n/m`. */
function shape(items: FocusItem[]): string[] {
  return items.map((item) => {
    if (item.kind === "full") {
      const id = item.entry.type === "event" ? item.entry.event.id : item.entry.group.items[0]!.id;
      return `${item.context ? "ctx" : "full"}:${id}`;
    }
    if (item.kind === "header") return `head:${item.event.id}${item.replies.length > 0 ? `+${item.replies.length}` : ""}`;
    return `fold:${item.comments}/${item.others}`;
  });
}

const VISIT = "2026-10-01T00:00:00Z";

test("discussion: quiet threads fold to headers, a thread with new replies keeps its parent open", () => {
  const entries = [
    comment("a", false),
    comment("a1", false, "a"),
    comment("a2", false, "a"),
    comment("b", false),
    comment("b1", false, "b"),
    comment("b2", false, "b"),
    comment("b3", false, "b"),
    comment("b4", false, "b"),
    comment("b5", false, "b"),
    comment("b6", true, "b"),
    comment("b7", false, "b"),
    comment("b8", true, "b"),
    comment("c", true),
  ];
  const items = focusEntries({ kind: "discussion", entries, answerId: null });
  expect(shape(items)).toEqual(["head:a+2", "ctx:b", "fold:4/0", "head:b5", "full:b6", "head:b7", "full:b8", "full:c"]);
  expect(canFocus(entries, VISIT)).toBe(true);
  expect(newCommentCount(entries)).toBe(3);
});

test("discussion: short runs of old replies stay as separate headers", () => {
  const entries = [comment("a", false), comment("a1", false, "a"), comment("a2", false, "a"), comment("a3", true, "a")];
  expect(shape(focusEntries({ kind: "discussion", entries, answerId: null }))).toEqual(["ctx:a", "head:a1", "head:a2", "full:a3"]);
});

test("discussion: a new top-level comment is not context, and its old replies fold", () => {
  const entries = [comment("a", true), comment("a1", false, "a")];
  expect(shape(focusEntries({ kind: "discussion", entries, answerId: null }))).toEqual(["full:a", "head:a1"]);
});

test("discussion: the chosen answer stays open even when old", () => {
  const entries = [comment("a", false), comment("a1", false, "a"), comment("a2", false, "a"), comment("b", true)];
  expect(shape(focusEntries({ kind: "discussion", entries, answerId: "a1" }))).toEqual(["ctx:a", "full:a1", "head:a2", "full:b"]);
});

test("flat: runs of old comments fold, keeping the one right before new activity", () => {
  const entries = [
    comment("c1", false),
    comment("c2", false),
    group("ref", false),
    comment("c3", false),
    comment("c4", true),
    other("closed", true),
    comment("c5", false),
    comment("c6", false),
  ];
  expect(shape(focusEntries({ kind: "issue", entries, answerId: null }))).toEqual([
    "fold:2/1",
    "head:c3",
    "full:c4",
    "full:closed",
    "fold:2/0",
  ]);
});

test("flat: one old comment and old one-line events stay as they are", () => {
  const entries = [comment("c1", false), group("ref", false), comment("c2", true)];
  expect(shape(focusEntries({ kind: "issue", entries, answerId: null }))).toEqual(["head:c1", "full:ref", "full:c2"]);
});

test("nothing to fold on a first visit, or when everything or nothing is new", () => {
  const mixed = [comment("c1", false), comment("c2", true)];
  expect(canFocus(mixed, null)).toBe(false);
  expect(canFocus([comment("c1", true), comment("c2", true)], VISIT)).toBe(false);
  expect(canFocus([comment("c1", false), comment("c2", false)], VISIT)).toBe(false);
  expect(canFocus([group("ref", false), comment("c2", true)], VISIT)).toBe(false);
});

test("an old comment edited after the last visit is marked edited; new ones are not", () => {
  const old = (comment("a", false) as { event: ViewEvent }).event;
  const edited = { ...old, data: { ...old.data, editedAt: "2026-10-05T00:00:00Z" } };
  expect(editedSinceVisit(edited, VISIT)).toBe(true);
  expect(editedSinceVisit({ ...edited, data: { ...old.data, editedAt: "2026-09-05T00:00:00Z" } }, VISIT)).toBe(false);
  expect(editedSinceVisit({ ...edited, isNew: true }, VISIT)).toBe(false);
  expect(editedSinceVisit(edited, null)).toBe(false);
  expect(editedSinceVisit(old, VISIT)).toBe(false);
});
