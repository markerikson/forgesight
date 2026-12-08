import { describe, expect, test } from "bun:test";
import {
  buildInboxPayload,
  entryKey,
  groupAuthors,
  groupTotals,
  hiddenActivitySince,
  type InboxGroup,
  type InboxPayload,
  isGroup,
  isNewWorkstream,
  reflowEntries,
  subjectWorkstream,
  type WorkstreamInput,
} from "./inbox.ts";
import type { InboxRow, Section } from "./pipeline/types.ts";
import { patchInbox, patchWorkstream } from "./state.ts";
import type { WorkstreamState } from "./workstream-state.ts";
import type { Workstream } from "./workstreams.ts";

const NOW = new Date("2026-11-24T12:00:00.000Z");
const NOW_ISO = NOW.toISOString();

function row(key: string, section: Section, overrides: Partial<InboxRow> = {}): InboxRow {
  return {
    key,
    repo: "replayio/backend",
    number: Number(key.split("#")[1] ?? 1),
    kind: "pr",
    title: `Title ${key}`,
    url: null,
    author: "stacker",
    state: "OPEN",
    draft: false,
    merged: false,
    ciState: null,
    reviewDecision: null,
    latestActor: null,
    section,
    reasons: [],
    summaryLine: "",
    newMeaningfulCount: 0,
    hiddenStats: { pushes: 0, merged: 0, closed: 0 },
    sortAt: "2026-11-01T00:00:00Z",
    snoozeUntil: null,
    unread: false,
    enrichError: null,
    findings: [],
    ...overrides,
  };
}

const SEEN: WorkstreamState = {
  priority: "normal",
  seenAt: "2026-11-01T00:00:00Z",
  seenSummaryHash: "h1",
  snoozeUntil: null,
  snoozeUntilHumanEvent: false,
  snoozeUntilReady: false,
  snoozedAt: null,
};

const K1 = "replayio/backend#1";
const K2 = "replayio/backend#2";
const K3 = "replayio/backend#3";
const K4 = "replayio/backend#4";

function input(
  overrides: { state?: Partial<WorkstreamState> | null; members?: string[]; workstream?: Partial<Workstream> } = {},
): WorkstreamInput {
  const members = overrides.members ?? [K1, K2, K3, K4];
  return {
    workstream: {
      id: "ws1",
      repo: "replayio/backend",
      name: "Stack: recording uploads",
      nameSource: "title",
      members,
      edges: members.slice(1).map((child, i) => ({ child, parent: members[i]! })),
      signals: ["stack"],
      author: "stacker",
      prefix: null,
      closed: false,
      closedAt: null,
      ...overrides.workstream,
    },
    state: overrides.state === null ? null : { ...SEEN, ...overrides.state },
    summary: { name: "Upload pipeline", text: "Reworks uploads.\nSecond line.", status: null, generatedAt: NOW_ISO, inputHash: "h1" },
  };
}

const ROWS = [
  row(K1, "updates", { sortAt: "2026-11-05T00:00:00Z" }),
  row(K2, "waiting", { sortAt: "2026-11-03T00:00:00Z" }),
  row(K3, "updates", { sortAt: "2026-11-07T00:00:00Z" }),
  row(K4, "hidden", { reasons: ["closedByAuthor"], state: "CLOSED" }),
  row("acme/app#9", "updates", { repo: "acme/app", sortAt: "2026-11-06T00:00:00Z" }),
];

function backendIn(section: Section): InboxRow[] {
  return ROWS.map((r) => (r.repo === "replayio/backend" ? { ...r, section } : r));
}
const BACKEND_HIDDEN = backendIn("hidden");
const BACKEND_SNOOZED = backendIn("snoozed");

function build(inputs: WorkstreamInput[], includeHidden = false, rows = ROWS): InboxPayload {
  return buildInboxPayload(rows, { includeHidden, now: NOW, workstreams: inputs });
}

function groupOf(payload: InboxPayload): InboxGroup {
  const group = payload.rows.find(isGroup);
  if (!group) throw new Error("no group listed");
  return group;
}

describe("unlisted members", () => {
  const K5 = "replayio/backend#5";
  const pull = {
    number: 5,
    title: "Listing only",
    url: "https://github.com/replayio/backend/pull/5",
    state: "OPEN" as const,
    draft: true,
    author: "stacker",
    updatedAt: "2026-11-04T00:00:00Z",
  };

  test("rows muted on their own and members without a thread are unlisted, in stack order", () => {
    const ws = { ...input({ members: [K1, K5, K2, K3, K4] }), pulls: { [K5]: pull } };
    const rows = ROWS.map((r) => (r.key === K4 ? { ...r, reasons: [...r.reasons, "muted" as const] } : r));
    const payload = build([ws], true, rows);
    const group = groupOf(payload);
    expect(group.members.map((m) => m.key)).toEqual([K1, K2, K3]);
    expect(group.unlisted).toEqual([
      { key: K5, ...pull, why: "noThread" },
      {
        key: K4,
        number: 4,
        title: `Title ${K4}`,
        url: null,
        state: "CLOSED",
        draft: false,
        author: "stacker",
        updatedAt: "2026-11-01T00:00:00Z",
        why: "hidden",
      },
    ]);
    expect(group.moreCount).toBe(2);
    expect(payload.rows.map(entryKey)).toContain(K4);
  });

  test("a snoozed member is unlisted as snoozed", () => {
    const rows = ROWS.map((r) => (r.key === K2 ? { ...r, section: "snoozed" as const } : r));
    const group = groupOf(build([input()], false, rows));
    expect(group.unlisted.map((m) => [m.key, m.why])).toEqual([[K2, "snoozed"]]);
  });
});

describe("buildInboxPayload with workstreams", () => {
  test("folds every member with a row into one row in stack order, Hidden ones included", () => {
    const payload = build([input()]);
    expect(payload.rows.map(entryKey)).toEqual(["workstream:ws1", "acme/app#9"]);
    const group = groupOf(payload);
    expect(group.members.map((m) => m.key)).toEqual([K1, K2, K3, K4]);
    expect(group.moreCount).toBe(0);
    expect(group.unlisted).toEqual([]);
    expect(group.section).toBe("waiting");
    expect(group.sortAt).toBe("2026-11-07T00:00:00Z");
    expect(group.name).toBe("Upload pipeline");
    expect(group.isNew).toBe(false);
  });

  test("a manual rename wins over the generated name", () => {
    expect(groupOf(build([input({ workstream: { name: "Mine", nameSource: "manual" } })])).name).toBe("Mine");
  });

  test("closed-by-author counts move into the group", () => {
    const payload = build([input()]);
    expect(groupOf(payload).closedByAuthor).toBe(1);
    expect(payload.closedByAuthor).toEqual([]);
  });

  test("a group counts once in the sidebar", () => {
    const payload = build([input()]);
    expect(payload.sidebar.sections).toMatchObject({ waiting: 1, updates: 1, hidden: 0 });
    expect(payload.sidebar.repos.find((r) => r.repo === "replayio/backend")).toEqual({
      repo: "replayio/backend",
      waiting: 1,
      updates: 0,
    });
  });

  test("low priority caps the group at Updates", () => {
    const group = groupOf(build([input({ state: { priority: "low" } })]));
    expect(group.section).toBe("updates");
    expect(group.priority).toBe("low");
  });

  test("a review request in a low-priority group stays its own row in Waiting", () => {
    const rows = ROWS.map((r) =>
      r.key === K2 ? { ...r, section: "waiting" as const, reasons: ["reviewRequested" as const] } : r,
    );
    const payload = build([input({ state: { priority: "low" } })], false, rows);
    const group = groupOf(payload);
    expect(group.section).toBe("updates");
    expect(group.members.map((m) => m.key)).not.toContain(K2);
    expect(payload.rows.find((e) => entryKey(e) === K2)?.section).toBe("waiting");
  });

  test("a muted group goes to Hidden but a review request still shows its member", () => {
    const rows = ROWS.map((r) => (r.key === K2 ? { ...r, reasons: ["reviewRequested" as const] } : r));
    const payload = build([input({ state: { priority: "muted" } })], false, rows);
    expect(payload.rows.map(entryKey)).toEqual([K2, "acme/app#9"]);
    const withHidden = build([input({ state: { priority: "muted" } })], true, rows);
    const group = groupOf(withHidden);
    expect(group.section).toBe("hidden");
    expect(group.members.map((m) => m.key)).toEqual([K1, K3, K4]);
  });

  test("a muted group with no member left to show is not listed", () => {
    // Members marked Done and quiet have no row at all.
    const rows = ROWS.filter((r) => !r.key.startsWith("replayio/"));
    const payload = build([input({ state: { priority: "muted" } })], true, rows);
    expect(payload.rows.map(entryKey)).toEqual(["acme/app#9"]);
    expect(payload.sidebar.sections.hidden).toBe(0);
  });

  test("a muted group lists its hidden members", () => {
    const group = groupOf(build([input({ state: { priority: "muted" } })], true, BACKEND_HIDDEN));
    expect(group.section).toBe("hidden");
    expect(group.members.map((m) => m.key)).toEqual([K1, K2, K3, K4]);
    expect(group.unlisted).toEqual([]);
  });

  test("a group with every member hidden goes to Hidden as one row", () => {
    const payload = build([input()], true, BACKEND_HIDDEN);
    expect(payload.rows.map(entryKey)).toEqual(["acme/app#9", "workstream:ws1"]);
    const group = groupOf(payload);
    expect(group.section).toBe("hidden");
    expect(group.members.map((m) => m.key)).toEqual([K1, K2, K3, K4]);
    expect(payload.sidebar.sections).toMatchObject({ waiting: 0, updates: 1, hidden: 1 });
    expect(build([input()], false, BACKEND_HIDDEN).rows.map(entryKey)).toEqual(["acme/app#9"]);
  });

  test("a snoozed group with every member hidden goes to Hidden", () => {
    const state = { snoozeUntil: "2026-12-01T00:00:00Z" };
    expect(groupOf(build([input({ state })], true, BACKEND_HIDDEN)).section).toBe("hidden");
  });

  test("a new group with every member hidden stays in Updates and lists them", () => {
    const payload = build([input({ state: null })], false, BACKEND_HIDDEN);
    const group = groupOf(payload);
    expect(group.section).toBe("updates");
    expect(group.members.map((m) => m.key)).toEqual([K1, K2, K3, K4]);
    expect(group.unlisted).toEqual([]);
    expect(group.sortAt).toBe("");
    expect(payload.sidebar.sections.hidden).toBe(0);
  });

  test("quiet activity on a Hidden member does not move a group listed outside Hidden", () => {
    const rows = ROWS.map((r) => (r.key === K4 ? { ...r, sortAt: "2026-11-20T00:00:00Z" } : r));
    const group = groupOf(build([input()], false, rows));
    expect(group.section).toBe("waiting");
    expect(group.sortAt).toBe("2026-11-07T00:00:00Z");
  });

  test("a member muted on its own stays its own row in Hidden", () => {
    const rows = ROWS.map((r) => (r.key === K4 ? { ...r, reasons: ["muted" as const] } : r));
    const payload = build([input()], true, rows);
    expect(groupOf(payload).members.map((m) => m.key)).toEqual([K1, K2, K3]);
    expect(payload.rows.find((e) => entryKey(e) === K4)?.section).toBe("hidden");
  });

  test("Hidden's activity line leaves out Hidden members of a group listed elsewhere", () => {
    const pushed = { sortAt: "2026-11-20T00:00:00Z", hiddenStats: { pushes: 3, merged: 0, closed: 0 } };
    const since = "2026-11-10T00:00:00Z";
    const listed = build([input()], true, [...ROWS.filter((r) => r.key !== K4), row(K4, "hidden", pushed)]);
    expect(hiddenActivitySince(listed.rows, since, null).items).toBe(0);
    const allHidden = build([input()], true, [...BACKEND_HIDDEN.filter((r) => r.key !== K4), row(K4, "hidden", pushed)]);
    expect(hiddenActivitySince(allHidden.rows, since, null)).toMatchObject({ items: 1, pushes: 3 });
  });

  test("a new group with no member left to show is not listed", () => {
    const rows = ROWS.filter((r) => !r.key.startsWith("replayio/"));
    expect(build([input({ state: null })], true, rows).rows.every((e) => !isGroup(e))).toBe(true);
  });

  test("a workstream never seen is new and sorts first in Updates", () => {
    const rows = ROWS.map((r) => (r.section === "waiting" ? row(r.key, "updates", { repo: r.repo, sortAt: r.sortAt }) : r));
    const payload = build([input({ state: null })], false, rows);
    expect(payload.rows.map(entryKey)).toEqual(["workstream:ws1", "acme/app#9"]);
    expect(groupOf(payload).isNew).toBe(true);
    expect(groupOf(payload).sortAt).toBe("2026-11-07T00:00:00Z");
  });

  test("a summary is marked changed when its hash differs from the seen one", () => {
    expect(groupOf(build([input()])).summary?.changed).toBe(false);
    expect(groupOf(build([input({ state: { seenSummaryHash: "old" } })])).summary?.changed).toBe(true);
  });

  test("a snoozed workstream sits in Snoozed", () => {
    const group = groupOf(build([input({ state: { snoozeUntil: "2026-12-01T00:00:00Z" } })]));
    expect(group.section).toBe("snoozed");
    expect(group.snoozed).toBe(true);
  });

  test("single-member workstreams stay plain rows", () => {
    expect(build([input({ members: [K1] })]).rows.every((e) => !isGroup(e))).toBe(true);
  });
});

describe("patchWorkstream", () => {
  test("muting moves the group out of the list and counts it as hidden", () => {
    const payload = build([input()]);
    const next = patchWorkstream(payload, "ws1", { kind: "setPriority", priority: "muted" }, NOW_ISO, {
      includeHidden: false,
    });
    expect(next.rows.map(entryKey)).toEqual(["acme/app#9"]);
    expect(next.sidebar.sections.hidden).toBe(payload.sidebar.sections.hidden + 1);
  });

  test("setting a priority clears the new flag", () => {
    const payload = build([input({ state: null })]);
    const next = patchWorkstream(payload, "ws1", { kind: "setPriority", priority: "low" }, NOW_ISO, {
      includeHidden: false,
    });
    const group = groupOf(next);
    expect(group.isNew).toBe(false);
    expect(group.section).toBe("updates");
  });

  test("seen clears the new flag and the changed summary", () => {
    const payload = build([input({ state: { seenAt: null, seenSummaryHash: "old" } })]);
    expect(groupOf(payload).isNew).toBe(true);
    const next = patchWorkstream(payload, "ws1", { kind: "seen", summaryHash: "h1" }, NOW_ISO, { includeHidden: false });
    expect(groupOf(next).isNew).toBe(false);
    expect(groupOf(next).summary?.changed).toBe(false);
  });

  test("snooze moves the group to Snoozed", () => {
    const payload = build([input()]);
    const op = { kind: "snooze", until: "2026-12-01T00:00:00Z", untilHumanEvent: false, untilReady: false } as const;
    const next = patchWorkstream(payload, "ws1", op, NOW_ISO, { includeHidden: false });
    expect(groupOf(next).section).toBe("snoozed");
  });

  test("rename changes the shown name", () => {
    const next = patchWorkstream(build([input()]), "ws1", { kind: "rename", name: "Uploads" }, NOW_ISO, {
      includeHidden: false,
    });
    expect(groupOf(next).name).toBe("Uploads");
  });

  test("add folds a loose row into the group", () => {
    const K5 = "replayio/backend#5";
    const rows = [...ROWS, row(K5, "updates", { sortAt: "2026-11-02T00:00:00Z" })];
    const payload = build([input()], false, rows);
    expect(payload.rows.map(entryKey)).toContain(K5);
    const next = patchWorkstream(payload, "ws1", { kind: "add", key: K5 }, NOW_ISO, { includeHidden: false });
    expect(next.rows.map(entryKey)).not.toContain(K5);
    expect(groupOf(next).members.map((m) => m.key)).toContain(K5);
  });

  test("remove puts the member back as its own row", () => {
    const next = patchWorkstream(build([input()]), "ws1", { kind: "remove", key: K3 }, NOW_ISO, {
      includeHidden: false,
    });
    expect(groupOf(next).members.map((m) => m.key)).toEqual([K1, K2, K4]);
    expect(next.rows.map(entryKey)).toContain(K3);
  });

  test("an unknown workstream leaves the payload alone", () => {
    const payload = build([input()]);
    expect(patchWorkstream(payload, "nope", { kind: "unsnooze" }, NOW_ISO, { includeHidden: false })).toBe(payload);
  });
});

describe("patchInbox on group members", () => {
  test("done on members drops them from the group", () => {
    const payload = build([input()]);
    const next = patchInbox(payload, [K1, K3], { kind: "done" }, NOW_ISO, { includeHidden: false });
    expect(groupOf(next).members.map((m) => m.key)).toEqual([K2, K4]);
    expect(groupOf(next).moreCount).toBe(2);
    expect(groupOf(next).unlisted).toEqual([]);
  });

  test("a read member stays in its group as a Hidden member", () => {
    const payload = build([input()]);
    const read = { ...ROWS[0]!, section: "hidden" as const, reasons: [] };
    const next = reflowEntries([...payload.rows.filter(isGroup), read]);
    const group = next.find(isGroup)!;
    expect(group.members.map((m) => [m.key, m.section])).toEqual([
      [K1, "hidden"],
      [K2, "waiting"],
      [K3, "updates"],
      [K4, "hidden"],
    ]);
    expect(group.section).toBe("waiting");
  });

  test("done on every shown member drops the group row", () => {
    const payload = build([input()]);
    const next = patchInbox(payload, [K1, K2, K3], { kind: "done" }, NOW_ISO, { includeHidden: false });
    expect(next.rows.map(entryKey)).toEqual(["acme/app#9"]);
  });

  test("done on the unlisted members of a muted group in Hidden drops the group", () => {
    const payload = build([input({ state: { priority: "muted" } })], true, BACKEND_SNOOZED);
    expect(groupOf(payload).unlisted).toHaveLength(4);
    // Snoozed rows not in the list, as when they were read in another section.
    const withoutRows = { ...payload, rows: payload.rows.filter((e) => isGroup(e) || e.section !== "snoozed") };
    const next = patchInbox(withoutRows, [K1, K2, K3, K4], { kind: "done" }, NOW_ISO, { includeHidden: true });
    expect(next.rows.map(entryKey)).toEqual(["acme/app#9"]);
  });
});

describe("subjectWorkstream", () => {
  test("gives the stack position, parent and children with titles", () => {
    const ws = subjectWorkstream(input(), K2, (k) => `Title ${k}`);
    expect(ws?.stack).toMatchObject({ parent: K1, children: [K3], position: 2, size: 4 });
    expect(ws?.titles).toEqual({ [K1]: `Title ${K1}`, [K3]: `Title ${K3}` });
    expect(ws?.name).toBe("Upload pipeline");
  });

  test("is null outside the workstream", () => {
    expect(subjectWorkstream(input(), "acme/app#9", () => null)).toBeNull();
  });

  test("a stacked member is stacked; a config group member is not", () => {
    expect(subjectWorkstream(input(), K2, () => null)?.stacked).toBe(true);
    const config = input({ workstream: { edges: [], signals: ["config"], nameSource: "config" } });
    const ws = subjectWorkstream(config, K2, () => null);
    expect(ws?.stacked).toBe(false);
    expect(ws?.stack).toMatchObject({ parent: null, children: [], size: 4 });
  });
});

describe("new workstream badge", () => {
  const unseen = (dates: { firstSeenAt?: string; repoFirstSeenAt?: string }) =>
    groupOf(build([{ ...input({ state: null }), ...dates }]));

  test("groups from the repo's first build are unseen but get no badge", () => {
    const group = unseen({ firstSeenAt: "2026-11-01T00:00:00Z", repoFirstSeenAt: "2026-11-01T00:00:00Z" });
    expect(group.isNew).toBe(true);
    expect(isNewWorkstream(group)).toBe(false);
  });

  test("groups of unknown age get no badge", () => {
    expect(isNewWorkstream(unseen({}))).toBe(false);
    expect(isNewWorkstream(unseen({ firstSeenAt: "2026-11-02T00:00:00Z" }))).toBe(false);
  });

  test("an unseen group found after the first build gets the badge until opened", () => {
    const dates = { firstSeenAt: "2026-11-02T00:00:00Z", repoFirstSeenAt: "2026-11-01T00:00:00Z" };
    expect(isNewWorkstream(unseen(dates))).toBe(true);
    const seen = groupOf(build([{ ...input(), ...dates }]));
    expect(isNewWorkstream(seen)).toBe(false);
  });

  test("only badged groups sort first in their section", () => {
    const rows = [row(K1, "updates", { sortAt: "2026-11-01T00:00:00Z" }), row(K2, "updates", { sortAt: "2026-11-01T00:00:00Z" }), row("acme/app#9", "updates", { repo: "acme/app", sortAt: "2026-11-06T00:00:00Z" })];
    const old = { ...input({ state: null, members: [K1, K2] }), firstSeenAt: "2026-11-01T00:00:00Z", repoFirstSeenAt: "2026-11-01T00:00:00Z" };
    expect(build([old], false, rows).rows.map(entryKey)).toEqual(["acme/app#9", "workstream:ws1"]);
    const fresh = { ...old, firstSeenAt: "2026-11-03T00:00:00Z" };
    expect(build([fresh], false, rows).rows.map(entryKey)).toEqual(["workstream:ws1", "acme/app#9"]);
  });
});

describe("groupTotals", () => {
  test("counts listed and unlisted members by state and finds the newest activity", () => {
    const members = [
      row(K1, "updates", { sortAt: "2026-11-05T00:00:00Z" }),
      row(K2, "waiting", { draft: true, sortAt: "2026-11-03T00:00:00Z" }),
      row(K3, "updates", { state: "MERGED", merged: true, sortAt: "2026-11-02T00:00:00Z" }),
    ];
    const base = { key: K4, number: 4, title: "t", url: null, draft: false, author: null, why: "noThread" as const };
    const unlisted = [
      { ...base, state: "CLOSED" as const, updatedAt: "2026-11-07T00:00:00Z" },
      { ...base, key: "replayio/backend#5", state: "MERGED" as const, updatedAt: null },
      { ...base, key: "replayio/backend#6", state: null, updatedAt: null },
    ];
    expect(groupTotals({ members, unlisted })).toEqual({
      open: 1,
      draft: 1,
      merged: 2,
      closed: 1,
      lastActivityAt: "2026-11-07T00:00:00Z",
    });
  });

  test("an empty group has no activity", () => {
    expect(groupTotals({ members: [], unlisted: [] })).toEqual({ open: 0, draft: 0, merged: 0, closed: 0, lastActivityAt: null });
  });
});

describe("groupAuthors", () => {
  test("ranks authors by member count over listed and unlisted members", () => {
    const members = [row(K1, "updates", { author: "bea" }), row(K2, "updates", { author: "al" })];
    const base = { number: 4, title: "t", url: null, draft: false, state: null, updatedAt: null, why: "hidden" as const };
    const unlisted = [
      { ...base, key: K3, author: "al" },
      { ...base, key: K4, author: "cy" },
      { ...base, key: "replayio/backend#5", author: null },
    ];
    expect(groupAuthors({ members, unlisted })).toEqual({ top: ["al", "bea"], others: 1 });
  });

  test("a group with no known authors has none", () => {
    expect(groupAuthors({ members: [], unlisted: [] })).toEqual({ top: [], others: 0 });
  });
});

describe("new issues groups", () => {
  const issue = (n: number, overrides: Partial<InboxRow> = {}) =>
    row(`acme/lib#${n}`, "updates", {
      repo: "acme/lib",
      kind: "issue",
      reasons: ["newIssue"],
      sortAt: `2026-11-0${n}T00:00:00Z`,
      ...overrides,
    });

  test("two or more new issues in a repo are grouped, newest first", () => {
    const payload = build([], false, [...ROWS, issue(1), issue(3), issue(2)]);
    const group = payload.rows.filter(isGroup).find((g) => g.newIssues);
    expect(group?.id).toBe("new-issues:acme/lib");
    expect(group?.members.map((m) => m.key)).toEqual(["acme/lib#3", "acme/lib#2", "acme/lib#1"]);
    expect(group?.section).toBe("updates");
    expect(payload.rows.some((r) => !isGroup(r) && r.repo === "acme/lib")).toBe(false);
  });

  test("a single new issue stays its own row", () => {
    const payload = build([], false, [...ROWS, issue(1), issue(2, { reasons: ["newActivity"] })]);
    expect(payload.rows.filter(isGroup)).toEqual([]);
  });

  test("the group splits back into rows when fewer than two new issues remain", () => {
    const payload = build([], false, [...ROWS, issue(1), issue(2)]);
    const group = payload.rows.find(isGroup);
    if (!group) throw new Error("expected a new issues group");
    const hidden = { ...group, members: group.members.map((m) => (m.number === 1 ? { ...m, section: "hidden" as const } : m)) };
    const reflowed = reflowEntries(payload.rows.map((e) => (e === group ? hidden : e)));
    expect(reflowed.filter(isGroup)).toEqual([]);
    expect(reflowed.map(entryKey)).toContain("acme/lib#2");
  });
});
