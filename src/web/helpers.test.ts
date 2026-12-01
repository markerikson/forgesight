import { describe, expect, test } from "bun:test";
import type { Event } from "../core/index.ts";
import { describeEvent } from "./events.ts";
import { avatarUrls, relativeTime, repoShortName, rowByline, stateBadge } from "./format.ts";
import { urlForState } from "./hooks/useUrlState.ts";
import { pathForSelection, selectionForPath } from "./paths.ts";
import { parseUrlState } from "./search-params.ts";
import { row, storeWith } from "./store/__fixtures__/inbox.ts";
import { urlStateRestored } from "./store/view.ts";

function event(kind: Event["kind"], data: Partial<Event["data"]> = {}): Event {
  return { id: "e1", at: "2026-11-23T10:00:00Z", actor: null, kind, data: { typename: "X", ...data } };
}

describe("describeEvent", () => {
  test("reviews include state and inline comment count", () => {
    expect(describeEvent(event("review", { reviewState: "APPROVED" }))).toBe("approved");
    expect(describeEvent(event("review", { reviewState: "CHANGES_REQUESTED", commentCount: 2 }))).toBe(
      "requested changes with 2 comments",
    );
  });

  test("pushes show the short sha and headline", () => {
    expect(describeEvent(event("commit", { sha: "1234567890abc", headline: "Fix tests" }))).toBe("pushed 1234567 Fix tests");
    expect(describeEvent(event("forcePush", { beforeSha: "aaaaaaaaa", afterSha: "bbbbbbbbb" }))).toBe(
      "force-pushed aaaaaaa → bbbbbbb",
    );
  });

  test("checked force-pushes say whether they only rebased", () => {
    const push = { beforeSha: "aaaaaaaaa", afterSha: "bbbbbbbbb" };
    expect(describeEvent(event("forcePush", { ...push, verdict: "rebase_only", onto: "master" }))).toBe(
      "rebased onto master",
    );
    expect(describeEvent(event("forcePush", { ...push, verdict: "rebase_only" }))).toBe("rebased");
    expect(describeEvent(event("forcePush", { ...push, verdict: "noop" }))).toBe("re-pushed, no change");
    expect(describeEvent(event("forcePush", { ...push, verdict: "changed" }))).toBe("force-pushed aaaaaaa → bbbbbbb");
  });

  test("references name the other item", () => {
    expect(
      describeEvent(event("crossReference", { ref: { kind: "pr", repo: "o/r", number: 5, title: "Fix" }, willClose: true })),
    ).toBe("will close this from o/r#5 Fix");
    expect(describeEvent(event("labeled", { label: "bug", added: false }))).toBe("removed label bug");
  });

  test("assigning yourself reads as self-assigned", () => {
    const actor = { login: "Domiii", isBot: false };
    expect(describeEvent({ ...event("assigned", { target: "domiii", added: true }), actor })).toBe("self-assigned");
    expect(describeEvent({ ...event("assigned", { target: "bob", added: true }), actor })).toBe("assigned bob");
  });

  test("unknown events fall back to a readable typename", () => {
    expect(describeEvent(event("unknown", { typename: "AutoMergeEnabledEvent" }))).toBe("auto merge enabled");
  });

  test("milestone changes name the milestone when it is known", () => {
    expect(describeEvent(event("milestoned", { milestone: "6.0", added: true }))).toBe("added this to milestone 6.0");
    expect(describeEvent(event("milestoned", { added: false }))).toBe("removed the milestone");
  });

  test("sub-issue changes without a loaded ref stay readable", () => {
    expect(describeEvent(event("subIssue", { typename: "SubIssueRemovedEvent", added: false }))).toBe("removed a sub-issue");
    expect(describeEvent(event("subIssue", { typename: "ParentIssueRemovedEvent", added: false }))).toBe(
      "removed a parent issue",
    );
  });
});

describe("rowByline", () => {
  test("drops the author's login from the summary and repeated latest actors", () => {
    expect(rowByline("Domiii", "Domiii pushed: fix", "Domiii")).toEqual({ summary: "pushed: fix", actor: null });
    expect(rowByline("bob", "alice commented: hi", "alice")).toEqual({ summary: "alice commented: hi", actor: null });
  });

  test("keeps a latest actor who is named nowhere else", () => {
    expect(rowByline("bob", "referenced in o/r#4", "carol")).toEqual({ summary: "referenced in o/r#4", actor: "carol" });
    expect(rowByline(null, "", "carol")).toEqual({ summary: "", actor: "carol" });
  });

  test("drops a latest actor the summary names anywhere", () => {
    expect(rowByline("bob", "alice commented: thanks @tpluscode", "tpluscode")).toEqual({
      summary: "alice commented: thanks @tpluscode",
      actor: null,
    });
    expect(rowByline("bob", "aryaemami59 assigned markerikson", "markerikson")).toEqual({
      summary: "aryaemami59 assigned markerikson",
      actor: null,
    });
    expect(rowByline("bob", "alice commented: see carol-bot", "carol")).toEqual({
      summary: "alice commented: see carol-bot",
      actor: "carol",
    });
  });

  test("an author's self-assignment names them once", () => {
    expect(rowByline("Domiii", "Domiii self-assigned", "Domiii")).toEqual({ summary: "self-assigned", actor: null });
  });
});

describe("avatarUrls", () => {
  test("users use their profile image, bots try the app avatar first", () => {
    expect(avatarUrls("alice", false)).toEqual(["https://github.com/alice.png?size=40"]);
    expect(avatarUrls("renovate", true)).toEqual([
      "https://avatars.githubusercontent.com/renovate%5Bbot%5D?s=40",
      "https://github.com/renovate.png?size=40",
    ]);
    expect(avatarUrls("renovate", null)).toEqual([
      "https://github.com/renovate.png?size=40",
      "https://avatars.githubusercontent.com/renovate%5Bbot%5D?s=40",
    ]);
  });
});

describe("parseUrlState", () => {
  test("reads the selection from the path, section and repo from the search", () => {
    expect(parseUrlState("/replayio/backend/14148", "?section=updates&repo=replayio%2Fbackend")).toEqual({
      section: "updates",
      repo: "replayio/backend",
      selectedKey: "replayio/backend#14148",
    });
  });

  test("reads thread and workstream paths", () => {
    expect(parseUrlState("/acme/app/@t9", "")).toEqual({ selectedKey: "acme/app@t9" });
    expect(parseUrlState("/ws/acme/app:ws:3", "")).toEqual({ selectedKey: "workstream:acme/app:ws:3" });
    expect(parseUrlState("/ws/acme/app%3Aws%3A3", "")).toEqual({ selectedKey: "workstream:acme/app:ws:3" });
  });

  test("falls back to an old ?sel=, which the path overrides", () => {
    expect(parseUrlState("/", "?sel=replayio%2Fbackend%2314148")).toEqual({ selectedKey: "replayio/backend#14148" });
    expect(parseUrlState("/acme/app/2", "?sel=acme%2Fapp%231")).toEqual({ selectedKey: "acme/app#2" });
  });

  test("ignores unknown sections, empty values and paths that name nothing", () => {
    expect(parseUrlState("/", "?section=bogus&repo=&sel=")).toEqual({});
    expect(parseUrlState("/acme/app/abc", "")).toEqual({});
    expect(parseUrlState("/ws/acme/app", "")).toEqual({});
    expect(parseUrlState("/ws/new-issues:acme", "")).toEqual({});
    expect(parseUrlState("/acme/app", "")).toEqual({});
  });
});

describe("paths", () => {
  test("maps list keys to paths and back", () => {
    for (const [key, path] of [
      ["acme/app#12", "/acme/app/12"],
      ["acme/app@t9", "/acme/app/@t9"],
      ["workstream:acme/app:ws:3", "/ws/acme/app:ws:3"],
      ["workstream:new-issues:acme/app", "/ws/new-issues:acme/app"],
    ] as const) {
      expect(pathForSelection(key)).toBe(path);
      expect(selectionForPath(path)).toBe(key);
    }
    expect(pathForSelection(null)).toBe("/");
  });
});

describe("urlForState", () => {
  test("leaves out the default section, an unset repo and an unset selection", () => {
    expect(urlForState(storeWith([]).getState())).toBe("/");
  });

  test("round-trips through parseUrlState", () => {
    const store = storeWith([row("acme/app#1", "updates")]);
    store.dispatch(urlStateRestored({ section: "updates", repo: "acme/app", selectedKey: "acme/app#1" }));
    const url = new URL(urlForState(store.getState()), "http://localhost");
    expect(url.pathname).toBe("/acme/app/1");
    expect(parseUrlState(url.pathname, url.search)).toEqual({
      section: "updates",
      repo: "acme/app",
      selectedKey: "acme/app#1",
    });
  });
});

describe("format", () => {
  const now = Date.parse("2026-11-23T12:00:00Z");

  test("relativeTime buckets", () => {
    expect(relativeTime("2026-11-23T11:59:30Z", now)).toBe("now");
    expect(relativeTime("2026-11-23T11:55:00Z", now)).toBe("5m");
    expect(relativeTime("2026-11-23T09:00:00Z", now)).toBe("3h");
    expect(relativeTime("2026-11-19T12:00:00Z", now)).toBe("4d");
    expect(relativeTime("2026-01-01T00:00:00Z", now)).toBe("2026-01-01");
    expect(relativeTime("garbage", now)).toBe("");
  });

  test("repoShortName and stateBadge", () => {
    expect(repoShortName("replayio/backend")).toBe("backend");
    expect(stateBadge("pr", "OPEN", false, true).tone).toBe("merged");
    expect(stateBadge("pr", "OPEN", true, false).tone).toBe("draft");
    expect(stateBadge("issue", "CLOSED", false, false).label).toBe("Closed issue");
  });
});
