import { costUsd, utcDayStart } from "../core/summaries/cost.ts";
import { DIGEST_MAX_TOKENS, type DigestRequest, renderDigestText } from "../core/summaries/digest.ts";
import { llmRetryDelayMs } from "../core/summaries/plan.ts";
import { OUTPUT_SCHEMAS } from "../core/summaries/schema.ts";
import type { SummaryRequest } from "../core/summaries/workstream.ts";
import { LlmError, type LlmClient } from "../llm/types.ts";
import { parseDigest, parseWorkstreamSummary } from "../llm/validate.ts";
import {
  claimLlmJobs,
  completeLlmJob,
  failLlmJob,
  llmSpendSince,
  type LlmJobKind,
  type LlmJobRecord,
  recordLlmCall,
  requeueStaleLlmJobs,
  saveSummary,
} from "../store/llm.ts";
import { appendChange } from "../store/views.ts";
import type { JobContext } from "./scheduler.ts";

export const LLM_CONCURRENCY = 2;
export const LLM_MAX_ATTEMPTS = 3;
const SUMMARY_MAX_TOKENS = 400;
/** A job still marked running after this long belongs to a worker that died mid-call. */
const STALE_RUNNING_MS = 10 * 60 * 1000;

/** What a queued job stores: the request plus the model chosen when it was queued. */
export type StoredRequest = SummaryRequest & { model: string } & Partial<Pick<DigestRequest, "meta">>;

interface Parsed {
  name: string | null;
  text: string;
  status: string | null;
  output: unknown;
}

function parseOutput(job: LlmJobRecord, req: StoredRequest, raw: unknown): Parsed | { error: string } {
  if (job.kind === "digest") {
    if (!req.meta) return { error: "Digest job has no input facts" };
    const digest = parseDigest(raw, req.meta);
    if ("error" in digest) return digest;
    return { name: digest.headline, text: renderDigestText(digest), status: digest.since, output: digest };
  }
  const summary = parseWorkstreamSummary(raw);
  if ("error" in summary) return summary;
  return { name: summary.name, text: summary.summary, status: summary.status ?? null, output: summary };
}

/** One client per job kind, built from that kind's task config. A missing kind stays queued. */
export type LlmClients = Partial<Record<LlmJobKind, LlmClient>>;

/**
 * Runs queued LLM jobs of every kind (workstream summaries and digests) up to two at a time
 * while today's spend is under `llm.dailyCapUsd`. Over the cap, jobs stay queued for the next
 * UTC day. Each saved result announces a change of its kind so open pages refetch.
 */
export function createLlmJobRunner(): (ctx: JobContext, clients: LlmClients) => Promise<boolean> {
  let capLoggedFor: string | null = null;

  async function runOne(ctx: JobContext, llm: LlmClient, job: LlmJobRecord): Promise<void> {
    const { db, config, clock, log } = ctx;
    const req = JSON.parse(job.requestJson) as StoredRequest;
    const prices = config.llm.prices;
    try {
      const result = await llm.complete({
        model: req.model,
        system: req.system,
        user: req.user,
        schema: OUTPUT_SCHEMAS[req.schemaName],
        maxTokens: job.kind === "digest" ? DIGEST_MAX_TOKENS : SUMMARY_MAX_TOKENS,
      });
      const cost = costUsd(result.usage, req.model, prices) ?? 0;
      const finishedAt = clock().toISOString();
      const parsed = parseOutput(job, req, result.output);
      const error = "error" in parsed ? parsed.error : null;
      recordLlmCall(db, {
        jobId: job.id,
        kind: job.kind,
        model: result.model,
        usage: result.usage,
        costUsd: cost,
        durationMs: result.durationMs,
        ok: error === null,
        error,
        createdAt: finishedAt,
      });
      if ("error" in parsed) {
        retryOrFail(ctx, job, parsed.error, job.attempts < LLM_MAX_ATTEMPTS);
        return;
      }
      saveSummary(db, {
        kind: job.kind,
        subjectKey: job.subjectKey,
        inputHash: job.inputHash,
        promptVersion: req.promptVersion,
        model: result.model,
        name: parsed.name,
        text: parsed.text,
        status: parsed.status,
        outputJson: JSON.stringify(parsed.output),
        costUsd: cost,
        createdAt: finishedAt,
      });
      appendChange(db, job.kind, job.subjectKey, finishedAt);
      completeLlmJob(db, job.id, finishedAt);
      log.info(`llm jobs: ${job.kind} ${job.subjectKey} done ($${cost.toFixed(4)})`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const usage = err instanceof LlmError ? err.usage : null;
      recordLlmCall(db, {
        jobId: job.id,
        kind: job.kind,
        model: req.model,
        usage: usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        costUsd: usage ? (costUsd(usage, req.model, prices) ?? 0) : 0,
        durationMs: null,
        ok: false,
        error: message,
        createdAt: clock().toISOString(),
      });
      const retryable = err instanceof LlmError ? err.retryable : false;
      retryOrFail(ctx, job, message, retryable && job.attempts < LLM_MAX_ATTEMPTS);
    }
  }

  function retryOrFail(ctx: JobContext, job: LlmJobRecord, error: string, retry: boolean): void {
    const now = ctx.clock();
    const retryAt = retry ? new Date(now.getTime() + llmRetryDelayMs(job.attempts)).toISOString() : null;
    failLlmJob(ctx.db, job.id, error, now.toISOString(), retryAt);
    // A digest someone is waiting for shows the failure instead of a placeholder that never ends.
    if (job.kind === "digest") appendChange(ctx.db, "digest", job.subjectKey, now.toISOString());
    const what = retryAt ? `retrying at ${retryAt}` : "giving up";
    ctx.log.warn(`llm jobs: ${job.kind} ${job.subjectKey} failed (${error}); ${what}`);
  }

  return async function runQueued(ctx: JobContext, clients: LlmClients): Promise<boolean> {
    const { db, config, clock, log } = ctx;
    const now = clock();
    requeueStaleLlmJobs(db, new Date(now.getTime() - STALE_RUNNING_MS).toISOString());
    const day = utcDayStart(now);
    const spent = llmSpendSince(db, day);
    if (spent >= config.llm.dailyCapUsd) {
      if (capLoggedFor !== day) {
        log.warn(`llm jobs: daily LLM cap $${config.llm.dailyCapUsd} reached ($${spent.toFixed(2)}); waiting for tomorrow`);
        capLoggedFor = day;
      }
      return false;
    }
    const kinds = (Object.keys(clients) as LlmJobKind[]).filter((k) => clients[k]);
    const jobs = claimLlmJobs(db, now.toISOString(), LLM_CONCURRENCY, kinds);
    if (jobs.length === 0) return false;
    await Promise.all(
      jobs.map((job) => {
        const llm = clients[job.kind];
        return llm ? runOne(ctx, llm, job) : Promise.resolve();
      }),
    );
    return true;
  };
}
