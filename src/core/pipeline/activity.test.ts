import { describe, expect, test } from "bun:test";
import { activityKinds, eventActivityKind } from "./row.ts";
import type { Round, RoundEntry, ViewEvent } from "./types.ts";

let seq = 0;

function event(kind: ViewEvent["kind"], opts: Partial<ViewEvent> = {}): ViewEvent {
  seq += 1;
  return {
    id: `e${seq}`,
    at: "2026-11-01T00:00:00Z",
    actor: null,
    kind,
    data: { typename: "IssueComment" },
    level: "show",
    isNew: true,
    ...opts,
  };
}

function round(...entries: RoundEntry[]): Round {
  return {
    startedBy: null,
    startLabel: null,
    startedAt: "2026-11-01T00:00:00Z",
    pushCount: 0,
    commits: [],
    entries,
    hiddenCount: 0,
    isNew: true,
  };
}

describe("eventActivityKind", () => {
  test("maps state changes to merged and closed", () => {
    expect(eventActivityKind(event("merged"))).toBe("merged");
    expect(eventActivityKind(event("closed"))).toBe("closed");
    expect(eventActivityKind(event("closedByPr"))).toBe("closed");
  });

  test("maps bot output to ci, whatever it says", () => {
    expect(eventActivityKind(event("comment", { actor: { login: "codecov", isBot: true } }))).toBe("ci");
    expect(eventActivityKind(event("comment", { botKind: "review" }))).toBe("ci");
    expect(eventActivityKind(event("unknown", { data: { typename: "CheckSuite" } }))).toBe("other");
  });

  test("maps pushes and human text", () => {
    expect(eventActivityKind(event("commit"))).toBe("pushes");
    expect(eventActivityKind(event("forcePush"))).toBe("pushes");
    expect(eventActivityKind(event("baseForcePush"))).toBe("pushes");
    expect(eventActivityKind(event("baseChanged"))).toBe("pushes");
    expect(eventActivityKind(event("comment", { actor: { login: "alice", isBot: false } }))).toBe("comments");
    expect(eventActivityKind(event("review", { actor: { login: "alice", isBot: false } }))).toBe("comments");
  });

  test("maps everything else to other", () => {
    expect(eventActivityKind(event("labeled"))).toBe("other");
    expect(eventActivityKind(event("reopened"))).toBe("other");
    expect(eventActivityKind(event("crossReference"))).toBe("other");
  });
});

describe("activityKinds", () => {
  test("collects the kinds of every new event, across rounds and collapsed groups", () => {
    const rounds = [
      round({ type: "event", event: event("comment", { actor: { login: "alice", isBot: false } }) }),
      round(
        { type: "group", group: { summary: "2 bot comments", items: [event("comment", { botKind: "ci" })], isNew: true } },
        { type: "event", event: event("merged") },
      ),
    ];
    expect(activityKinds(rounds, "OPEN", []).sort()).toEqual(["ci", "comments", "merged"]);
  });

  test("ignores events that are not new, even in the same round", () => {
    const rounds = [
      round(
        { type: "event", event: event("merged", { isNew: false }) },
        { type: "event", event: event("commit", { actor: { login: "bob", isBot: false } }) },
      ),
    ];
    expect(activityKinds(rounds, "MERGED", [])).toEqual(["pushes"]);
  });

  test("with no new events, a fresh ci_activity thread reads as ci", () => {
    expect(activityKinds([], "OPEN", ["ci_activity"])).toEqual(["ci"]);
    expect(activityKinds([], "OPEN", ["subscribed"])).toEqual(["other"]);
  });

  test("a fresh ci_activity thread counts over the subject's state", () => {
    expect(activityKinds([], "MERGED", ["ci_activity"])).toEqual(["ci"]);
  });

  test("with no threads and no new events, the row reads as its state", () => {
    expect(activityKinds([], "MERGED", [])).toEqual(["merged"]);
    expect(activityKinds([], "CLOSED", [])).toEqual(["closed"]);
    expect(activityKinds([], "OPEN", [])).toEqual(["other"]);
  });

  test("new events take precedence over thread reasons", () => {
    const rounds = [round({ type: "event", event: event("comment", { actor: { login: "alice", isBot: false } }) })];
    expect(activityKinds(rounds, "OPEN", ["ci_activity"])).toEqual(["comments"]);
  });
});
