import { describe, expect, test } from "bun:test";
import type { DigestArea } from "../config.ts";
import type { InboxRow } from "../pipeline/types.ts";
import {
  areaCandidates,
  bodySummary,
  buildDigestRequest,
  type DigestInput,
  type DigestPrInput,
  digestReuse,
  digestScopeKey,
  digestWindowStart,
  finishDigest,
  parseDigestScopeKey,
  renderDigestText,
  selectDigestRows,
  summaryExcerpt,
} from "./digest.ts";

const areas: DigestArea[] = [
  {
    id: "react",
    label: "React analysis",
    strong: [/\bReact\b/, /\b[Ff]iber/, /InspectElement/],
    weak: [],
    describe: "reading React internals from recordings",
  },
  {
    id: "perf",
    label: "Processing performance",
    strong: [],
    weak: [/perf/i, /cache/i],
    describe: "how fast recordings are processed",
  },
];

const TEMPLATE_BODY = `What is this change?
---
Moves the cache warmup into the processor.

How will you know if this change did what you intended after deployment?
---
Dashboards.

Did you add tests for this change?
---
Yes

If not, why not? (No judgement, we've all been there)
---
Common reasons (feel free to add your own):
- [ ] I would have to write a new test harness
What Linear issues does this resolve?
---
Fixes https://linear.app/replay/issue/TT-`;

function pr(number: number, extra: Partial<DigestPrInput> = {}): DigestPrInput {
  return {
    number,
    title: `Change ${number}`,
    author: "alice",
    state: "merged",
    draft: false,
    body: null,
    workstreamId: null,
    ...extra,
  };
}

function input(prs: DigestPrInput[], extra: Partial<DigestInput> = {}): DigestInput {
  return {
    scope: { kind: "hidden", repo: "o/r" },
    since: "2026-12-07T00:00:00.000Z",
    prs,
    workstreams: [],
    areas: [],
    ...extra,
  };
}

describe("scope keys", () => {
  test("round trip", () => {
    for (const scope of [
      { kind: "hidden", repo: "o/r" },
      { kind: "week", repo: "o/r" },
      { kind: "person", repo: "o/r", login: "Domiii" },
    ] as const) {
      expect(parseDigestScopeKey(digestScopeKey(scope))).toEqual(scope);
    }
    expect(parseDigestScopeKey("o/r:nope")).toBeNull();
    expect(parseDigestScopeKey("hidden")).toBeNull();
  });
});

describe("digestWindowStart", () => {
  const now = new Date("2026-12-09T18:47:00Z");
  const hidden = { kind: "hidden", repo: "o/r" } as const;

  test("hidden uses since, floored to the hour", () => {
    expect(digestWindowStart(hidden, now, { since: "2026-12-08T09:12:00Z" })).toBe("2026-12-08T09:00:00.000Z");
  });

  test("hidden covers at least 6 hours and at most 7 days", () => {
    expect(digestWindowStart(hidden, now, { since: "2026-12-09T17:00:00Z" })).toBe("2026-12-09T12:00:00.000Z");
    expect(digestWindowStart(hidden, now, { since: "2026-11-01T00:00:00Z" })).toBe("2026-12-02T18:00:00.000Z");
    expect(digestWindowStart(hidden, now)).toBe("2026-12-08T18:00:00.000Z");
  });

  test("person rounds to the UTC day", () => {
    const person = { kind: "person", repo: "o/r", login: "a" } as const;
    expect(digestWindowStart(person, now)).toBe("2026-12-06T00:00:00.000Z");
    expect(digestWindowStart(person, now, { days: 1 })).toBe("2026-12-08T00:00:00.000Z");
    expect(digestWindowStart(person, now, { days: 5 })).toBe("2026-12-06T00:00:00.000Z");
  });

  test("week goes back 7 days", () => {
    expect(digestWindowStart({ kind: "week", repo: "o/r" }, now)).toBe("2026-12-02T18:00:00.000Z");
  });
});

describe("selectDigestRows", () => {
  const row = (number: number, extra: Partial<InboxRow>): InboxRow =>
    ({
      key: `o/r#${number}`,
      repo: "o/r",
      number,
      kind: "pr",
      author: "alice",
      section: "hidden",
      reasons: [],
      sortAt: "2026-12-08T00:00:00Z",
      ...extra,
    }) as InboxRow;
  const rows = [
    row(1, {}),
    row(2, { reasons: ["closedByAuthor"] }),
    row(3, { section: "updates" }),
    row(4, { sortAt: "2026-12-01T00:00:00Z" }),
    row(5, { kind: "issue" }),
    row(6, { repo: "o/other" }),
    row(7, { author: "Bob", section: "updates" }),
  ];
  const since = "2026-12-07T00:00:00Z";

  test("hidden: hidden PRs after since, not closed by their authors", () => {
    expect(selectDigestRows({ kind: "hidden", repo: "o/r" }, rows, since).map((r) => r.number)).toEqual([1]);
  });

  test("hidden: leaves out rows marked Done with nothing newer", () => {
    const withMore = [...rows, row(8, { sortAt: "2026-12-08T02:00:00Z" })];
    const doneAt = new Map([
      ["o/r#1", "2026-12-08T01:00:00Z"],
      ["o/r#8", "2026-12-08T01:00:00Z"],
    ]);
    const picked = selectDigestRows({ kind: "hidden", repo: "o/r" }, withMore, since, doneAt);
    expect(picked.map((r) => r.number)).toEqual([8]);
  });

  test("week: every section", () => {
    expect(selectDigestRows({ kind: "week", repo: "o/r" }, rows, since).map((r) => r.number)).toEqual([1, 2, 3, 7]);
  });

  test("person: author match ignores case", () => {
    const scope = { kind: "person", repo: "o/r", login: "bob" } as const;
    expect(selectDigestRows(scope, rows, since).map((r) => r.number)).toEqual([7]);
  });
});

describe("excerpts", () => {
  test("takes the Summary section of agent-written bodies", () => {
    const body = "🤖\n\n# Summary\n- Moves render facts\n- Adds tests\n\n# Test plan\n- ran it";
    expect(bodySummary(body)).toBe("- Moves render facts\n- Adds tests");
    expect(summaryExcerpt(body)).toBe("- Moves render facts - Adds tests");
  });

  test("strips the PR template", () => {
    expect(summaryExcerpt(TEMPLATE_BODY)).toBe("Moves the cache warmup into the processor. Dashboards. Yes");
  });

  test("finds a Summary section inside the template", () => {
    expect(summaryExcerpt("🤖\n\nWhat is this change?\n---\n\n# Summary\n\n- Fix it\n")).toBe("- Fix it");
  });

  test("truncates to the limit", () => {
    const text = summaryExcerpt("word ".repeat(100), 20);
    expect(text).toBe("word word word word…");
  });
});

describe("areaCandidates", () => {
  test("strong matches on the title", () => {
    expect(areaCandidates({ number: 14755, title: "React render facts: move to the react layer", body: null }, areas))
      .toEqual([{ pr: 14755, area: "react", strong: true }]);
  });

  test("weak matches in the summary need confirming", () => {
    expect(areaCandidates({ number: 1, title: "Tidy", body: "# Summary\nWarm the cache early" }, areas)).toEqual([
      { pr: 1, area: "perf", strong: false },
    ]);
  });

  test("no match", () => {
    expect(areaCandidates({ number: 1, title: "Reactivate users", body: null }, areas)).toEqual([]);
  });
});

describe("buildDigestRequest", () => {
  test("lists PRs by state with counts from code", () => {
    const req = buildDigestRequest(
      input([
        pr(10, { title: "Merge one", body: "# Summary\nDid a thing" }),
        pr(11, { title: "Open one", state: "open", draft: true }),
        pr(12, { title: "Closed one", state: "closed", author: "bob" }),
      ]),
    );
    expect(req.user).toMatchSnapshot();
    expect(req.user).toContain("3 PRs had activity: 1 merged, 1 open, 1 closed.");
    expect(req.meta.prs.map((p) => p.number)).toEqual([12, 11, 10]);
    expect(req.system).toContain('"mine": always empty.');
  });

  test("tags members of summarized open workstreams instead of quoting them", () => {
    const req = buildDigestRequest(
      input(
        [
          pr(1, { workstreamId: "ws1", body: "# Summary\nhidden text", state: "open" }),
          pr(2, { workstreamId: "ws2", body: "# Summary\nshown text" }),
        ],
        {
          workstreams: [
            { id: "ws1", name: "Python runtime", open: true, summary: "Adds Python.", status: null, summaryHash: "h1" },
            { id: "ws2", name: "Old", open: false, summary: "Old work.", status: null, summaryHash: "h2" },
            { id: "ws3", name: "Unused", open: true, summary: "Unused.", status: null, summaryHash: "h3" },
          ],
        },
      ),
    );
    expect(req.user).toContain('- "Python runtime": Adds Python.');
    expect(req.user).toContain('- #1 alice: Change 1 [workstream "Python runtime"]');
    expect(req.user).not.toContain("hidden text");
    expect(req.user).toContain("shown text");
    expect(req.user).not.toContain("Unused");
    expect(req.user).not.toContain('"Old"');
  });

  test("marks area candidates and explains them in the system prompt", () => {
    const req = buildDigestRequest(
      input([pr(14786, { title: "React: one owner rule for InspectElement" }), pr(5, { title: "Speed up perf cache" })], {
        areas,
      }),
    );
    expect(req.user).toContain("- #14786 alice: React: one owner rule for InspectElement [react?]");
    expect(req.user).toContain("- #5 alice: Speed up perf cache [perf?]");
    expect(req.system).toContain("- react (React analysis): reading React internals from recordings");
    expect(req.meta.candidates).toEqual([
      { pr: 14786, area: "react", strong: true },
      { pr: 5, area: "perf", strong: false },
    ]);
  });

  test("person scope asks not to name the author every sentence", () => {
    const req = buildDigestRequest(input([pr(1)], { scope: { kind: "person", repo: "o/r", login: "alice" } }));
    expect(req.system).toContain("do not name them in every sentence");
    expect(req.user).toContain("Author: alice");
  });

  test("hash ignores descriptions and titles but not states", () => {
    const base = buildDigestRequest(input([pr(1, { state: "open" }), pr(2)]));
    const edited = buildDigestRequest(input([pr(1, { state: "open", body: "new text", title: "T" }), pr(2)]));
    const merged = buildDigestRequest(input([pr(1), pr(2)]));
    expect(edited.inputHash).toBe(base.inputHash);
    expect(merged.inputHash).not.toBe(base.inputHash);
  });

  test("over budget, drops excerpts in order and then collapses runs", () => {
    const prs = [
      pr(1, { title: "cases: one", body: "test case body" }),
      pr(2, { title: "Real change", body: "merged body" }),
      pr(3, { state: "open", title: "Open change", body: "open body" }),
      pr(4, { state: "closed", title: "Closed", body: "closed body" }),
    ];
    const full = buildDigestRequest(input(prs)).user;
    const tight = buildDigestRequest(input(prs), full.length - 1).user;
    expect(tight).not.toContain("closed body");
    expect(tight).toContain("test case body");

    const smaller = buildDigestRequest(input(prs), full.length - 30).user;
    expect(smaller).not.toContain("test case body");
    expect(smaller).toContain("merged body");

    const many = Array.from({ length: 5 }, (_, i) => pr(100 + i, { title: `node-recording: case ${i}` }));
    const collapsed = buildDigestRequest(input(many), 10).user;
    expect(collapsed).toContain("- #104 alice: node-recording: case 4");
    expect(collapsed).toContain('- 4 more "node-recording" PRs by alice');
    expect(collapsed).not.toContain("case 0");
    expect(collapsed).toContain("5 PRs had activity: 5 merged, 0 open, 0 closed.");
  });
});

describe("finishDigest", () => {
  const req = buildDigestRequest(
    input([pr(1, { title: "React fiber walk" }), pr(2, { title: "Faster cache" }), pr(3), pr(4), pr(5)], { areas }),
  );

  test("drops unknown PR numbers, caps lists and keeps strong matches", () => {
    const out = finishDigest(
      {
        headline: " Head ",
        themes: Array.from({ length: 8 }, (_, i) => ({
          title: `T${i}`,
          why: "w",
          landed: "l",
          inProgress: "",
          keyPrs: [1, 2, 99, 3, 4, 5, 1],
        })),
        notable: [
          { pr: 99, why: "x" },
          { pr: 1, why: "a" },
          { pr: 2, why: "b" },
          { pr: 3, why: "c" },
          { pr: 4, why: "d" },
        ],
        mine: [
          { pr: 2, area: "perf", why: "Cache work" },
          { pr: 3, area: "perf", why: "not a candidate" },
        ],
      },
      req.meta,
    );
    expect(out.headline).toBe("Head");
    expect(out.themes).toHaveLength(6);
    expect(out.themes[0]?.keyPrs).toEqual([1, 2, 3, 4]);
    expect(out.themes[1]?.keyPrs).toEqual([5]);
    expect(out.themes[2]?.keyPrs).toEqual([]);
    expect(out.notable.map((n) => n.pr)).toEqual([1, 2, 3]);
    expect(out.mine).toEqual([
      { pr: 2, area: "perf", why: "Cache work", confirmed: true },
      { pr: 1, area: "react", why: "", confirmed: false },
    ]);
    expect(renderDigestText(out)).toContain("In your areas:\n#2 [perf] Cache work\n#1 [react]");
  });

  test("blanks filler text and drops test-case PRs from notable", () => {
    const testReq = buildDigestRequest(
      input([pr(1, { title: "chromium-recording: add case" }), pr(2, { title: "Protocol change" })], { areas }),
    );
    const theme = (landed: string, inProgress: string) => ({ title: "t", why: "w", landed, inProgress, keyPrs: [] });
    const out = finishDigest(
      {
        headline: "h",
        themes: [
          theme("None.", "No PRs are open."),
          theme("Nothing from this theme has merged yet.", "n/a"),
          theme("Added X.", "Adds Y."),
          theme("Nothing merged", "No longer opens a second socket. Adds a retry."),
        ],
        notable: [
          { pr: 1, why: "test" },
          { pr: 2, why: "api" },
        ],
        mine: [],
      },
      testReq.meta,
    );
    expect(out.themes.map((t) => [t.landed, t.inProgress])).toEqual([
      ["", ""],
      ["", ""],
      ["Added X.", "Adds Y."],
      ["", "No longer opens a second socket. Adds a retry."],
    ]);
    expect(out.notable.map((n) => n.pr)).toEqual([2]);
  });
});

describe("digestReuse", () => {
  const prs = (n: number) => Array.from({ length: n }, (_, i) => ({ number: i + 1, state: "merged" as const, title: "" }));
  const since = "2026-12-07T00:00:00.000Z";

  test("reuses when at most 10% is new", () => {
    expect(digestReuse({ since, prs: prs(20) }, { since, prs: prs(22) })).toEqual({ reusable: true, newerCount: 2 });
    expect(digestReuse({ since, prs: prs(20) }, { since, prs: prs(23) })).toEqual({ reusable: false, newerCount: 3 });
  });

  test("not when a cached PR left the window or the window moved", () => {
    expect(digestReuse({ since, prs: prs(20) }, { since, prs: prs(19) }).reusable).toBe(false);
    expect(digestReuse({ since: "2026-12-06T00:00:00.000Z", prs: prs(20) }, { since, prs: prs(20) }).reusable).toBe(
      false,
    );
  });
});
