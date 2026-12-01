import type { SubjectKey } from "../core/types.ts";
import { parseSubjectRef, parseWorkstreamSegments } from "../web/paths.ts";

/**
 * The last segment of a subject path (`/<owner>/<repo>/<ref>`, and the same under `/api/subjects/`): a PR or
 * issue number, or `@<threadId>` for a notification without one. Parses to the part of the subject key after
 * `<owner>/<repo>`: `#12` or `@t9`. Anything else throws, which Timber turns into a 404.
 */
export const subjectRefCodec = {
  parse(value: string | string[] | undefined): string {
    const ref = typeof value === "string" ? parseSubjectRef(value) : null;
    if (ref === null) throw new Error(`Not a subject number or @threadId: ${String(value)}`);
    return ref;
  },
  serialize(ref: string): string {
    return ref.startsWith("#") ? ref.slice(1) : ref;
  },
};

/** The rest of a `/ws/<owner>/<repo>:ws:<n>` path, parsed to the workstream id. Anything else throws (a 404). */
export const workstreamIdCodec = {
  __catchAll: true as const,
  parse(value: string | string[] | undefined): string {
    const segments = typeof value === "string" ? value.split("/") : (value ?? []);
    const id = parseWorkstreamSegments(segments);
    if (id === null) throw new Error(`Not a workstream id: ${String(value)}`);
    return id;
  },
  serialize(id: string): string {
    return id;
  },
};

export function subjectKeyFor(owner: string, repo: string, ref: string): SubjectKey {
  return `${owner}/${repo}${ref}`;
}
