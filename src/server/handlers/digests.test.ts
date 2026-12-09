import { describe, expect, test } from "bun:test";
import { resolveConfig } from "../../config/load.ts";
import type { InboxRow } from "../../core/pipeline/types.ts";
import type { StoredDigest } from "../../core/summaries/digest.ts";
import type { SubjectViewRecord, ViewDetail, ViewRow } from "../../core/types.ts";
import { completeLlmJob, claimLlmJobs, recordLlmCall, saveSummary } from "../../store/llm.ts";
import { putViews } from "../../store/views.ts";
import { testCtx } from "../test-ctx.ts";
import { type DigestResponse, digestHandler, readDigest, refreshDigestHandler } from "./digests.ts";

const NOW = new Date("2026-12-09T12:00:00Z");
const REPO = "o/r";
const SCOPE = `${REPO}:hidden`;
const SINCE = "2026-12-08T12:00:00.000Z";

function row(number: number, extra: Partial<InboxRow> = {}): InboxRow {
  return {
    key: `${REPO}#${number}`,
    repo: REPO,
    number,
    kind: "pr",
    title: `PR ${number}`,
    url: "",
    author: "alice",
    state: "OPEN",
    draft: false,
    merged: false,
    ciState: null,
    reviewDecision: null,
    latestActor: null,
    section: "hidden",
    reasons: [],
    summaryLine: "",
    newMeaningfulCount: 0,
    hiddenStats: { pushes: 0, merged: false, closed: false },
    sortAt: "2026-12-09T10:00:00Z",
    snoozeUntil: null,
    unread: false,
    enrichError: null,
    findings: [],
    ...extra,
  } as InboxRow;
}

function setup(rows: InboxRow[], repoEntry: Record<string, unknown> = { view: "overview" }) {
  const config = resolveConfig({ me: "mark", repos: { [REPO]: repoEntry }, llm: { dailyCapUsd: 1 } });
  const ctx = testCtx(NOW, { config });
  const views = rows.map(
    (r): SubjectViewRecord => ({
      subjectKey: r.key,
      pipelineVersion: 1,
      configHash: "h",
      section: r.section,
      sortAt: r.sortAt,
      score: 0,
      repo: REPO,
      stackId: null,
      row: r as unknown as ViewRow,
      detail: {} as ViewDetail,
      computedAt: NOW.toISOString(),
    }),
  );
  putViews(ctx.db, views, NOW.toISOString());
  return ctx;
}

const url = (extra = "") => `http://localhost/api/digests?scope=${encodeURIComponent(SCOPE)}&since=${SINCE}${extra}`;

function finish(ctx: ReturnType<typeof setup>, digest: Partial<StoredDigest> = {}) {
  const [job] = claimLlmJobs(ctx.db, NOW.toISOString(), 1);
  if (!job) throw new Error("no job");
  const req = JSON.parse(job.requestJson);
  const stored: StoredDigest = {
    headline: "Things happened.",
    themes: [],
    notable: [],
    mine: [],
    scopeKey: req.meta.scopeKey,
    since: req.meta.since,
    prs: req.meta.prs,
    areas: [],
    ...digest,
  };
  saveSummary(ctx.db, {
    kind: "digest",
    subjectKey: job.subjectKey,
    inputHash: job.inputHash,
    promptVersion: 1,
    model: req.model,
    name: stored.headline,
    text: stored.headline,
    status: stored.since,
    outputJson: JSON.stringify(stored),
    costUsd: 0.003,
    createdAt: NOW.toISOString(),
  });
  completeLlmJob(ctx.db, job.id, NOW.toISOString());
  return job;
}

describe("digest handlers", () => {
  test("rejects a missing or bad scope", async () => {
    const ctx = setup([]);
    expect((await digestHandler(new Request("http://localhost/api/digests"), ctx)).status).toBe(400);
    expect((await digestHandler(new Request("http://localhost/api/digests?scope=nope"), ctx)).status).toBe(400);
  });

  test("is disabled for repos that do not use the overview", () => {
    const ctx = setup([row(1)], { view: "list" });
    expect(readDigest(ctx, { kind: "hidden", repo: REPO }, { since: SINCE }).state).toBe("disabled");
  });

  test("reports an empty window without queueing", async () => {
    const ctx = setup([row(1, { section: "updates" })]);
    const res = await digestHandler(new Request(url("&ifNeeded=1")), ctx);
    const body = (await res.json()) as DigestResponse;
    expect(body.state).toBe("empty");
    expect(claimLlmJobs(ctx.db, NOW.toISOString(), 5)).toEqual([]);
  });

  test("plain GET does not queue; ifNeeded queues once and then reports ready", async () => {
    const ctx = setup([row(1), row(2, { state: "MERGED", merged: true })]);
    const idle = (await (await digestHandler(new Request(url()), ctx)).json()) as DigestResponse;
    expect(idle).toMatchObject({ state: "idle", prCount: 2, digest: null, since: SINCE });

    const res = await digestHandler(new Request(url("&ifNeeded=1")), ctx);
    expect(res.status).toBe(202);
    const queued = (await res.json()) as DigestResponse;
    expect(queued.state).toBe("queued");
    expect(queued.pendingSince).toBe(NOW.toISOString());
    const again = (await (await digestHandler(new Request(url("&ifNeeded=1")), ctx)).json()) as DigestResponse;
    expect(again.state).toBe("queued");

    const job = finish(ctx);
    expect(job.kind).toBe("digest");
    expect(job.subjectKey).toBe(SCOPE);
    expect(JSON.parse(job.requestJson).model).toBe("claude-haiku-5-5");
    const ready = (await (await digestHandler(new Request(url("&ifNeeded=1")), ctx)).json()) as DigestResponse;
    expect(ready).toMatchObject({ state: "ready", current: true, newerCount: 0 });
    expect(ready.digest?.headline).toBe("Things happened.");
    expect(claimLlmJobs(ctx.db, NOW.toISOString(), 5)).toEqual([]);
  });

  test("keeps the previous digest visible while a new one is queued", async () => {
    const ctx = setup([row(1), row(2)]);
    readDigest(ctx, { kind: "hidden", repo: REPO }, { since: SINCE, enqueue: "ifNeeded" });
    finish(ctx);
    putViews(ctx.db, [1, 2].map((n) => ({
      subjectKey: `${REPO}#${n}`,
      pipelineVersion: 1,
      configHash: "h",
      section: "hidden",
      sortAt: "2026-12-09T11:00:00Z",
      score: 0,
      repo: REPO,
      stackId: null,
      row: row(n, { state: "MERGED", merged: true, sortAt: "2026-12-09T11:00:00Z" }) as unknown as ViewRow,
      detail: {} as ViewDetail,
      computedAt: NOW.toISOString(),
    })), NOW.toISOString());
    const body = readDigest(ctx, { kind: "hidden", repo: REPO }, { since: SINCE, enqueue: "ifNeeded" });
    expect(body).toMatchObject({ state: "queued", current: false, newerCount: 2 });
    expect(body.digest?.headline).toBe("Things happened.");
  });

  test("Refresh queues again even when the digest is current", async () => {
    const ctx = setup([row(1)]);
    readDigest(ctx, { kind: "hidden", repo: REPO }, { since: SINCE, enqueue: "ifNeeded" });
    finish(ctx);
    const res = await refreshDigestHandler(new Request(url(), { method: "POST" }), ctx);
    expect(res.status).toBe(202);
    expect(((await res.json()) as DigestResponse).state).toBe("queued");
  });

  test("does not queue past the daily cap", () => {
    const ctx = setup([row(1)]);
    recordLlmCall(ctx.db, {
      jobId: null,
      kind: "digest",
      model: "claude-haiku-5-5",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      costUsd: 2,
      durationMs: null,
      ok: true,
      error: null,
      createdAt: NOW.toISOString(),
    });
    const body = readDigest(ctx, { kind: "hidden", repo: REPO }, { since: SINCE, enqueue: "ifNeeded" });
    expect(body.state).toBe("budget");
    expect(claimLlmJobs(ctx.db, NOW.toISOString(), 5)).toEqual([]);
  });
});
