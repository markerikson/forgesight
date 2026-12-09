import { digestsEnabled, repoConfig } from "../../core/config.ts";
import { workstreamDisplayName } from "../../core/inbox.ts";
import { utcDayStart } from "../../core/summaries/cost.ts";
import {
  buildDigestRequest,
  type DigestPrInput,
  type DigestRequest,
  type DigestScope,
  type DigestWorkstreamInput,
  digestReuse,
  digestScopeKey,
  digestWindowStart,
  parseDigestScopeKey,
  prStateOf,
  selectDigestRows,
  type StoredDigest,
} from "../../core/summaries/digest.ts";
import { doneTimes, prBodies, repoRowsSince } from "../../store/digests.ts";
import {
  enqueueLlmJob,
  getSummary,
  lastLlmJobFor,
  latestSummary,
  latestWorkstreamSummaries,
  llmSpendSince,
  type SummaryRecord,
} from "../../store/llm.ts";
import { listWorkstreams, workstreamIdsFor } from "../../store/workstreams.ts";
import type { ServerCtx } from "../ctx.ts";
import { badRequest } from "../body.ts";

/**
 * - `ready`: the digest shown covers the current PRs (or close enough; see `newerCount`).
 * - `queued` / `running`: a new digest is on its way; `digest` is the previous one, if any.
 * - `failed`: the last attempt for this input failed; Refresh tries again.
 * - `budget`: today's LLM spending cap is reached.
 * - `idle`: no digest for this input and none was requested.
 * - `empty`: no PR activity in the window.
 * - `disabled`: digests are off for the repo.
 */
export type DigestState = "ready" | "queued" | "running" | "failed" | "budget" | "idle" | "empty" | "disabled";

export interface DigestResponse {
  scope: string;
  /** Start of the window, after rounding and clamping. */
  since: string;
  prCount: number;
  state: DigestState;
  /** The newest digest for the scope, current or not. */
  digest: StoredDigest | null;
  generatedAt: string | null;
  /** True when `digest` describes the current input, possibly missing `newerCount` PRs. */
  current: boolean;
  /** PRs that are new or changed state since `digest` was made. */
  newerCount: number;
  /** When the pending job was queued or started, for an elapsed-time display. */
  pendingSince: string | null;
  error: string | null;
}

type Enqueue = "never" | "ifNeeded" | "always";

function digestRequest(ctx: ServerCtx, scope: DigestScope, since: string): DigestRequest {
  const db = ctx.db;
  const candidates = repoRowsSince(db, scope.repo, since);
  const done = scope.kind === "hidden" ? doneTimes(db, candidates.map((r) => r.key)) : new Map<string, string>();
  const rows = selectDigestRows(scope, candidates, since, done);
  const keys = rows.map((r) => r.key);
  const bodies = prBodies(db, scope.repo, keys);
  const wsIds = workstreamIdsFor(db, keys);
  const usedIds = new Set(wsIds.values());
  const stored = listWorkstreams(db, scope.repo).filter((ws) => usedIds.has(ws.id));
  const summaries = latestWorkstreamSummaries(db, stored.map((ws) => ws.id));
  const workstreams = stored.map((ws): DigestWorkstreamInput => {
    const summary = summaries.get(ws.id);
    return {
      id: ws.id,
      name: workstreamDisplayName(ws, summary?.name),
      open: !ws.closed,
      summary: summary?.text ?? null,
      status: summary?.status ?? null,
      summaryHash: summary?.inputHash ?? null,
    };
  });
  const prs = rows.map(
    (row): DigestPrInput => ({
      number: row.number as number,
      title: row.title,
      author: row.author,
      state: prStateOf(row),
      draft: row.draft,
      body: bodies.get(row.key) ?? null,
      workstreamId: wsIds.get(row.key) ?? null,
    }),
  );
  return buildDigestRequest({ scope, since, prs, workstreams, areas: repoConfig(ctx.config, scope.repo).areas });
}

function storedDigest(summary: SummaryRecord | null): StoredDigest | null {
  if (!summary) return null;
  try {
    return JSON.parse(summary.outputJson) as StoredDigest;
  } catch {
    return null;
  }
}

/**
 * The digest for a scope and the state of the next one. With `enqueue`, a digest that does not
 * match the current input is queued at once; `ifNeeded` skips that when the input's last attempt
 * failed, and `always` (Refresh) queues even a current digest again.
 */
export function readDigest(
  ctx: ServerCtx,
  scope: DigestScope,
  options: { since?: string | null; days?: number | null; enqueue?: Enqueue } = {},
): DigestResponse {
  const now = ctx.now();
  const since = digestWindowStart(scope, now, options);
  const base = {
    since,
    digest: null,
    generatedAt: null,
    current: false,
    newerCount: 0,
    pendingSince: null,
    error: null,
  };
  if (!digestsEnabled(repoConfig(ctx.config, scope.repo))) {
    return { ...base, scope: digestScopeKey(scope), prCount: 0, state: "disabled" };
  }
  const request = digestRequest(ctx, scope, since);
  const key = request.meta.scopeKey;
  const prCount = request.meta.prs.length;
  if (prCount === 0) return { ...base, scope: key, prCount, state: "empty" };

  const exact = getSummary(ctx.db, "digest", key, request.inputHash);
  const latest = exact ?? latestSummary(ctx.db, "digest", key);
  const digest = storedDigest(latest);
  const reuse = digest ? digestReuse(digest, request.meta) : { reusable: false, newerCount: 0 };
  const current = exact !== null || reuse.reusable;
  const shown = {
    ...base,
    scope: key,
    prCount,
    digest,
    generatedAt: latest?.createdAt ?? null,
    current,
    newerCount: exact ? 0 : reuse.newerCount,
  };

  let job = lastLlmJobFor(ctx.db, "digest", key, request.inputHash);
  const pending = job?.status === "queued" || job?.status === "running";
  const enqueue = options.enqueue ?? "never";
  const overCap = llmSpendSince(ctx.db, utcDayStart(now)) >= ctx.config.llm.dailyCapUsd;
  const wanted =
    enqueue === "always" ||
    (enqueue === "ifNeeded" && !current && job?.status !== "failed");
  if (wanted && !pending && !overCap) {
    const model = ctx.config.llm.tasks.digest.model;
    const at = now.toISOString();
    enqueueLlmJob(
      ctx.writeDb(),
      { kind: "digest", subjectKey: key, inputHash: request.inputHash, requestJson: JSON.stringify({ ...request, model }) },
      at,
    );
    job = lastLlmJobFor(ctx.writeDb(), "digest", key, request.inputHash);
  }

  if (job?.status === "queued" || job?.status === "running") {
    if (overCap) return { ...shown, state: "budget" };
    return { ...shown, state: job.status, pendingSince: job.startedAt ?? job.createdAt, error: job.error };
  }
  if (current) return { ...shown, state: "ready" };
  if (overCap) return { ...shown, state: "budget" };
  if (job?.status === "failed") return { ...shown, state: "failed", error: job.error };
  return { ...shown, state: "idle" };
}

function parseScope(url: URL): DigestScope | Response {
  const raw = url.searchParams.get("scope");
  if (!raw) return badRequest("scope is required");
  const scope = parseDigestScopeKey(raw);
  if (!scope) return badRequest(`bad scope ${raw}`);
  return scope;
}

function options(url: URL) {
  const days = url.searchParams.get("days");
  return { since: url.searchParams.get("since"), days: days === null ? null : Number(days) };
}

/**
 * `GET /api/digests?scope=<owner/repo>:hidden&since=<iso>`: the digest for the scope. With
 * `ifNeeded=1` (the page showing the digest), queues a new one when the shown one is out of date.
 */
export async function digestHandler(req: Request, ctx: ServerCtx): Promise<Response> {
  const url = new URL(req.url);
  const scope = parseScope(url);
  if (scope instanceof Response) return scope;
  const enqueue = url.searchParams.get("ifNeeded") === "1" ? "ifNeeded" : "never";
  const body = readDigest(ctx, scope, { ...options(url), enqueue });
  return Response.json(body, { status: body.state === "queued" || body.state === "running" ? 202 : 200 });
}

/** `POST /api/digests?scope=...&since=...`: Refresh. Queues a new digest even after a failure. */
export async function refreshDigestHandler(req: Request, ctx: ServerCtx): Promise<Response> {
  const url = new URL(req.url);
  const scope = parseScope(url);
  if (scope instanceof Response) return scope;
  const body = readDigest(ctx, scope, { ...options(url), enqueue: "always" });
  return Response.json(body, { status: body.state === "queued" || body.state === "running" ? 202 : 200 });
}
