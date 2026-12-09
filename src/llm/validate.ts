import { type } from "arktype";
import { type DigestMeta, finishDigest, type StoredDigest } from "../core/summaries/digest.ts";
import type { WorkstreamSummaryOutput } from "../core/summaries/schema.ts";

const note = type({ pr: "number.integer", why: "string" });

const digest = type({
  headline: "string > 0",
  themes: type({
    title: "string > 0",
    why: "string",
    landed: "string",
    inProgress: "string",
    keyPrs: "number.integer[]",
  })
    .array()
    .atLeastLength(1),
  notable: note.array(),
  "mine?": type({ pr: "number.integer", area: "string", why: "string" }).array(),
});

/** Validates a digest and drops PR numbers the input did not list. Returns an error message instead of throwing. */
export function parseDigest(raw: unknown, meta: DigestMeta): StoredDigest | { error: string } {
  const out = digest(raw);
  if (out instanceof type.errors) return { error: `Invalid digest: ${out.summary}` };
  return finishDigest({ ...out, mine: out.mine ?? [] }, meta);
}

const workstreamSummary = type({
  name: "string > 0",
  summary: "string > 0",
  "status?": "string",
});

/** Validates and tidies model output. Returns an error message instead of throwing. */
export function parseWorkstreamSummary(raw: unknown): WorkstreamSummaryOutput | { error: string } {
  const out = workstreamSummary(raw);
  if (out instanceof type.errors) return { error: `Invalid workstream summary: ${out.summary}` };
  const result: WorkstreamSummaryOutput = {
    name: out.name.trim().replace(/[.\s]+$/, ""),
    summary: out.summary.trim(),
  };
  if (!result.name || !result.summary) return { error: "Invalid workstream summary: empty name or summary" };
  const status = out.status?.trim();
  if (status) result.status = status;
  return result;
}
