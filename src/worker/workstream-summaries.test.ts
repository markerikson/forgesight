import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { resolveConfig } from "../config/load.ts";
import type { UserConfig } from "../config/schema.ts";
import { openPullsMetaKey } from "../core/meta-keys.ts";
import type { Workstream } from "../core/workstreams.ts";
import { Governor, MemoryApiCallLog } from "../github/budget.ts";
import { FakeGitHubClient } from "../github/fake.ts";
import type { OpenPull, OpenPullsListing } from "../github/queries/open-pulls.ts";
import type { GqlErrorEntry } from "../github/types.ts";
import { FakeLlmClient } from "../llm/fake.ts";
import { LlmError } from "../llm/types.ts";
import { enqueueLlmJob, latestWorkstreamSummaries, llmSpendSince } from "../store/llm.ts";
import { setMeta } from "../store/meta.ts";
import { getPrTexts } from "../store/pr-texts.ts";
import { memoryDb } from "../store/test-db.ts";
import { writeWorkstreams } from "../store/workstreams.ts";
import type { JobContext, JobResult, Logger } from "./scheduler.ts";
import {
  createWorkstreamSummaryJobs,
  LLM_MAX_ATTEMPTS,
  type WorkstreamSummariesDeps,
} from "./workstream-summaries.ts";

const REPO = "acme/app";
const HOUR = 60 * 60_000;
const quietLog: Logger = { info() {}, warn() {}, error() {} };

interface Pr {
  number: number;
  title: string;
  body: string;
  updatedAt: string;
  state?: "OPEN" | "CLOSED" | "MERGED";
}

function setup(user: UserConfig = {}) {
  let now = new Date("2026-11-24T12:00:00.000Z");
  const clock = () => now;
  const config = resolveConfig(user);
  const db = memoryDb();
  const gh = new FakeGitHubClient(clock);
  const prs = new Map<number, Pr>();
  /** PR numbers that come back null without a NOT_FOUND error. */
  const flaky = new Set<number>();
  gh.graphqlHandler = (query) => {
    const repository: Record<string, unknown> = {};
    const errors: GqlErrorEntry[] = [];
    for (const [, alias, n] of query.matchAll(/(p\d+): pullRequest\(number: (\d+)\)/g)) {
      const pr = prs.get(Number(n));
      repository[alias as string] = pr
        ? { number: pr.number, title: pr.title, bodyText: pr.body, updatedAt: pr.updatedAt, isDraft: false, state: pr.state ?? "OPEN" }
        : null;
      if (!pr && !flaky.has(Number(n))) {
        errors.push({ message: "Could not resolve", type: "NOT_FOUND", path: ["repository", alias as string] });
      }
    }
    return {
      data: { repository },
      cost: 1,
      remaining: 4000,
      resetAt: new Date(now.getTime() + HOUR),
      gatewayErrors: 0,
      ...(errors.length > 0 ? { errors } : {}),
    };
  };
  const ctx: JobContext = {
    db,
    gh,
    governor: new Governor(new MemoryApiCallLog(), config.budget, clock),
    config,
    clock,
    log: quietLog,
  };
  const advance = (ms: number) => {
    now = new Date(now.getTime() + ms);
  };
  const setPr = (pr: Pr) => {
    prs.set(pr.number, pr);
    const open = [...prs.values()].filter((p) => (p.state ?? "OPEN") === "OPEN");
    writeListing(db, open, now.toISOString());
  };
  return { db, gh, ctx, prs, flaky, setPr, advance, clock };
}

function writeListing(db: Database, prs: Pr[], at: string): void {
  const pulls: OpenPull[] = prs.map((p) => ({
    number: p.number,
    title: p.title,
    author: "mark",
    authorType: "User",
    headRef: `branch-${p.number}`,
    baseRef: "main",
    headSha: `sha${p.number}`,
    updatedAt: p.updatedAt,
    isDraft: false,
  }));
  const listing: OpenPullsListing = { repo: REPO, fetchedAt: at, pulls };
  setMeta(db, openPullsMetaKey(REPO), JSON.stringify(listing), at);
}

function workstream(id: number, members: number[]): Workstream {
  return {
    id: `${REPO}:ws:${id}`,
    repo: REPO,
    name: `stack ${id}`,
    nameSource: "title",
    members: members.map((n) => `${REPO}#${n}`),
    edges: [],
    signals: ["stack"],
    author: "mark",
    prefix: null,
    closed: false,
    closedAt: null,
  };
}

/** Runs the texts job then the summaries job, as one scheduler tick does. */
function bothJobs(deps: WorkstreamSummariesDeps): { run(ctx: JobContext): Promise<JobResult> } {
  const { texts, summaries } = createWorkstreamSummaryJobs(deps);
  return {
    async run(ctx) {
      const fetched = await texts.run(ctx);
      const ran = summaries ? await summaries.run(ctx) : "idle";
      return fetched === "worked" || ran === "worked" ? "worked" : "idle";
    },
  };
}

function pr(number: number, updatedAt = "2026-11-24T10:00:00Z"): Pr {
  return { number, title: `Step ${number}`, body: `Does step ${number}.`, updatedAt };
}

describe("workstream summaries job", () => {
  test("texts use GitHub in the GitHub chain; summaries get their own turn and make no GitHub calls", async () => {
    const { gh, ctx, setPr } = setup();
    setPr(pr(1));
    const llm = new FakeLlmClient();
    const { texts, summaries } = createWorkstreamSummaryJobs({ llm, workstreams: () => [workstream(1, [1])] });
    expect(texts.ownTurn).toBeUndefined();
    expect(summaries?.ownTurn).toBe(true);

    expect(await texts.run(ctx)).toBe("worked");
    expect(gh.calls).toHaveLength(1);
    expect(await summaries?.run(ctx)).toBe("worked");
    expect(gh.calls).toHaveLength(1);
    expect(llm.requests).toHaveLength(1);

    expect(createWorkstreamSummaryJobs({ llm: null }).summaries).toBeNull();
  });

  test("digest jobs go to the digest client and wait while there is none", async () => {
    const { db, ctx } = setup();
    const request = { promptVersion: 1, system: "s", user: "u", schemaName: "repo_digest", inputHash: "h", model: "m" };
    enqueueLlmJob(
      db,
      { kind: "digest", subjectKey: `${REPO}:hidden`, inputHash: "h", requestJson: JSON.stringify(request) },
      ctx.clock().toISOString(),
    );
    const llm = new FakeLlmClient();
    const workstreamOnly = createWorkstreamSummaryJobs({ llm, workstreams: () => [] });
    expect(await workstreamOnly.summaries?.run(ctx)).toBe("idle");
    expect(llm.requests).toHaveLength(0);

    const digestLlm = new FakeLlmClient();
    const both = createWorkstreamSummaryJobs({ llm, digestLlm, workstreams: () => [] });
    expect(await both.summaries?.run(ctx)).toBe("worked");
    expect(llm.requests).toHaveLength(0);
    expect(digestLlm.requests).toHaveLength(1);
    expect(createWorkstreamSummaryJobs({ llm: null, digestLlm }).summaries).not.toBeNull();
  });

  test("fetches member texts, summarizes once, then stays idle", async () => {
    const { db, gh, ctx, setPr } = setup();
    setPr(pr(1));
    setPr(pr(2));
    const llm = new FakeLlmClient(() => ({ name: "Auth rework", summary: "Moves login to tokens." }));
    const job = bothJobs({ llm, workstreams: () => [workstream(1, [1, 2])] });

    expect(await job.run(ctx)).toBe("worked");
    expect(gh.calls).toHaveLength(1);
    expect([...getPrTexts(db, REPO, [1, 2]).keys()]).toEqual([1, 2]);
    expect(llm.requests).toHaveLength(1);
    expect(llm.requests[0]?.model).toBe("claude-haiku-5-5");
    expect(llm.requests[0]?.user).toContain("## #1 Step 1");

    const summary = latestWorkstreamSummaries(db).get(`${REPO}:ws:1`);
    expect(summary).toMatchObject({ name: "Auth rework", text: "Moves login to tokens.", status: null });
    // 1000 input + 100 output tokens at Haiku 5.5 prices
    expect(llmSpendSince(db, "2026-11-24T00:00:00.000Z")).toBeCloseTo(0.00015, 7);

    expect(await job.run(ctx)).toBe("idle");
    expect(gh.calls).toHaveLength(1);
    expect(llm.requests).toHaveLength(1);
  });

  test("without an LLM client it only syncs texts", async () => {
    const { db, ctx, setPr } = setup();
    setPr(pr(1));
    const job = bothJobs({ llm: null, workstreams: () => [workstream(1, [1])] });
    expect(await job.run(ctx)).toBe("worked");
    expect(getPrTexts(db, REPO, [1]).size).toBe(1);
    expect(await job.run(ctx)).toBe("idle");
    expect(latestWorkstreamSummaries(db).size).toBe(0);
  });

  test("a description change waits out the 6 hour interval; a push alone never resummarizes", async () => {
    const { db, gh, ctx, setPr, advance } = setup();
    setPr(pr(1));
    const llm = new FakeLlmClient();
    const job = bothJobs({ llm, workstreams: () => [workstream(1, [1])] });
    await job.run(ctx);
    expect(llm.requests).toHaveLength(1);

    // A push bumps updatedAt: texts are refetched, but the input hash is unchanged.
    advance(7 * HOUR);
    setPr(pr(1, "2026-11-24T18:00:00Z"));
    await job.run(ctx);
    expect(gh.calls).toHaveLength(2);
    expect(llm.requests).toHaveLength(1);

    // The first summary is 7 hours old, so an edited description summarizes right away.
    setPr({ ...pr(1, "2026-11-24T19:00:00Z"), body: "Now also does step 1b." });
    await job.run(ctx);
    expect(llm.requests).toHaveLength(2);

    // Another edit within 6 hours of that summary waits.
    advance(HOUR);
    setPr({ ...pr(1, "2026-11-24T20:00:00Z"), body: "And step 1c." });
    await job.run(ctx);
    expect(llm.requests).toHaveLength(2);

    advance(5 * HOUR);
    await job.run(ctx);
    expect(llm.requests).toHaveLength(3);
    expect(latestWorkstreamSummaries(db).size).toBe(1);
  });

  test("summaries wait for stale PR texts to be refetched", async () => {
    const { ctx, setPr, advance } = setup();
    setPr(pr(1));
    const llm = new FakeLlmClient();
    let members = [1];
    const { texts, summaries } = createWorkstreamSummaryJobs({ llm, workstreams: () => [workstream(1, members)] });
    await texts.run(ctx);
    await summaries?.run(ctx);
    expect(llm.requests).toHaveLength(1);

    // #2 joins and its text is fetched, then #1 is edited after that fetch.
    advance(7 * HOUR);
    members = [1, 2];
    setPr(pr(2));
    await texts.run(ctx);
    setPr({ ...pr(1, "2026-11-24T18:00:00Z"), body: "Now also does step 1b." });
    expect(await summaries?.run(ctx)).toBe("idle");
    expect(llm.requests).toHaveLength(1);

    await texts.run(ctx);
    expect(await summaries?.run(ctx)).toBe("worked");
    expect(llm.requests).toHaveLength(2);
    expect(llm.requests[1]?.user).toContain("step 1b");
  });

  test("a member that leaves the open listing is refetched for its closed state", async () => {
    const { db, gh, ctx, setPr, advance } = setup();
    setPr(pr(1));
    setPr(pr(2));
    const llm = new FakeLlmClient();
    const job = bothJobs({ llm, workstreams: () => [workstream(1, [1, 2])] });
    await job.run(ctx);
    expect(getPrTexts(db, REPO, [2]).get(2)).toMatchObject({ state: "OPEN" });

    // #2 is closed without merging. The new listing drops it and there is no subject row.
    advance(7 * HOUR);
    setPr({ ...pr(2, "2026-11-24T18:00:00Z"), state: "CLOSED" });
    await job.run(ctx);
    expect(gh.calls).toHaveLength(2);
    expect(getPrTexts(db, REPO, [2]).get(2)).toMatchObject({ state: "CLOSED" });
    expect(llm.requests).toHaveLength(2);
    expect(llm.requests[1]?.user).toContain("## #2 Step 2 [closed]");

    // Once stored as closed, it is not asked for again.
    advance(HOUR);
    setPr(pr(3));
    expect(await job.run(ctx)).toBe("idle");
    expect(gh.calls).toHaveLength(2);
  });

  test("runs at most two calls per pass", async () => {
    const { ctx, setPr } = setup();
    for (const n of [1, 2, 3]) setPr(pr(n));
    const llm = new FakeLlmClient();
    const job = bothJobs({
      llm,
      workstreams: () => [workstream(1, [1]), workstream(2, [2]), workstream(3, [3])],
    });
    await job.run(ctx);
    expect(llm.requests).toHaveLength(2);
    await job.run(ctx);
    expect(llm.requests).toHaveLength(3);
  });

  test("over the daily cap, jobs wait and the last summary stays", async () => {
    const { db, ctx, setPr, advance } = setup({ llm: { dailyCapUsd: 0.0001 } });
    setPr(pr(1));
    const llm = new FakeLlmClient(() => ({ name: "First", summary: "First summary." }));
    const job = bothJobs({ llm, workstreams: () => [workstream(1, [1])] });
    await job.run(ctx);
    expect(llm.requests).toHaveLength(1);

    advance(7 * HOUR);
    setPr({ ...pr(1, "2026-11-24T18:00:00Z"), title: "Renamed step" });
    llm.handler = () => ({ name: "Second", summary: "Second summary." });
    await job.run(ctx);
    expect(llm.requests).toHaveLength(1);
    expect(latestWorkstreamSummaries(db).get(`${REPO}:ws:1`)?.name).toBe("First");

    // Next UTC day
    advance(6 * HOUR);
    await job.run(ctx);
    expect(llm.requests).toHaveLength(2);
    expect(latestWorkstreamSummaries(db).get(`${REPO}:ws:1`)?.name).toBe("Second");
  });

  test("retries retryable failures with backoff and gives up after the attempt limit", async () => {
    const { db, ctx, setPr, advance } = setup();
    setPr(pr(1));
    const llm = new FakeLlmClient(() => {
      throw new LlmError("overloaded", 529, true);
    });
    const job = bothJobs({ llm, workstreams: () => [workstream(1, [1])] });
    await job.run(ctx);
    expect(llm.requests).toHaveLength(1);
    await job.run(ctx);
    expect(llm.requests).toHaveLength(1);

    for (let i = 1; i < LLM_MAX_ATTEMPTS + 2; i++) {
      advance(HOUR);
      // oxlint-disable-next-line no-await-in-loop -- each pass depends on the previous one
      await job.run(ctx);
    }
    expect(llm.requests).toHaveLength(LLM_MAX_ATTEMPTS);
    expect(latestWorkstreamSummaries(db).size).toBe(0);
  });

  test("invalid model output is retried, then accepted", async () => {
    const { db, ctx, setPr, advance } = setup();
    setPr(pr(1));
    let calls = 0;
    const llm = new FakeLlmClient(() => (++calls === 1 ? { summary: "no name" } : { name: "Ok", summary: "Fine." }));
    const job = bothJobs({ llm, workstreams: () => [workstream(1, [1])] });
    await job.run(ctx);
    advance(HOUR);
    await job.run(ctx);
    expect(llm.requests).toHaveLength(2);
    expect(latestWorkstreamSummaries(db).get(`${REPO}:ws:1`)?.name).toBe("Ok");
  });

  test("a member GitHub cannot return does not block the summary", async () => {
    const { ctx, gh, setPr, prs } = setup();
    setPr(pr(1));
    const llm = new FakeLlmClient();
    const job = bothJobs({ llm, workstreams: () => [workstream(1, [1, 9])] });
    expect(prs.has(9)).toBe(false);
    await job.run(ctx);
    expect(llm.requests).toHaveLength(1);
    expect(llm.requests[0]?.user).toContain("(description not available)");
    await job.run(ctx);
    expect(gh.calls).toHaveLength(1);
  });

  test("a member that comes back empty without NOT_FOUND is asked for again", async () => {
    const { ctx, gh, setPr, flaky, advance } = setup();
    setPr(pr(1));
    flaky.add(2);
    const llm = new FakeLlmClient();
    const job = bothJobs({ llm, workstreams: () => [workstream(1, [1, 2])] });
    await job.run(ctx);
    expect(llm.requests).toHaveLength(0);

    flaky.delete(2);
    setPr(pr(2));
    advance(HOUR);
    await job.run(ctx);
    expect(gh.calls).toHaveLength(2);
    expect(llm.requests).toHaveLength(1);
    expect(llm.requests[0]?.user).toContain("## #2 Step 2");
  });

  test("a non-retryable failure waits out the summary interval before trying again", async () => {
    const { db, ctx, setPr, advance } = setup();
    setPr(pr(1));
    let fail = true;
    const llm = new FakeLlmClient(() => {
      if (fail) throw new LlmError("bad request", 400, false);
      return { name: "Recovered", summary: "Works again." };
    });
    const job = bothJobs({ llm, workstreams: () => [workstream(1, [1])] });
    await job.run(ctx);
    expect(llm.requests).toHaveLength(1);
    for (let i = 0; i < 5; i++) {
      advance(HOUR);
      // oxlint-disable-next-line no-await-in-loop -- each pass depends on the previous one
      expect(await job.run(ctx)).toBe("idle");
    }
    expect(llm.requests).toHaveLength(1);
    expect(latestWorkstreamSummaries(db).size).toBe(0);

    fail = false;
    advance(HOUR);
    await job.run(ctx);
    expect(llm.requests).toHaveLength(2);
    expect(latestWorkstreamSummaries(db).get(`${REPO}:ws:1`)?.text).toBe("Works again.");
  });

  test("by default summarizes the stored workstreams", async () => {
    const { db, ctx, setPr, clock } = setup();
    setPr(pr(1));
    setPr(pr(2));
    writeWorkstreams(db, REPO, [workstream(1, [1, 2])], new Set(), clock().toISOString());
    const llm = new FakeLlmClient();
    await bothJobs({ llm }).run(ctx);
    expect(llm.requests).toHaveLength(1);
    expect(llm.requests[0]?.user).toContain("## #2 Step 2");
    expect(latestWorkstreamSummaries(db).has(`${REPO}:ws:1`)).toBe(true);
  });
});
