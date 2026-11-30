import type { SubjectKey } from "../core/types.ts";

/**
 * The last segment of `/api/subjects/<owner>/<repo>/<ref>` (the client's `subjectPath`): a PR or
 * issue number, or `@<threadId>` for a notification without one. Parses to the part of the
 * subject key after `<owner>/<repo>`: `#12` or `@t9`. Anything else throws, which Timber turns
 * into a 404.
 */
export const subjectRefCodec = {
  parse(value: string | string[] | undefined): string {
    if (typeof value === "string") {
      if (/^\d+$/.test(value)) return `#${value}`;
      if (value.startsWith("@") && value.length > 1) return value;
    }
    throw new Error(`Not a subject number or @threadId: ${String(value)}`);
  },
  serialize(ref: string): string {
    return ref.startsWith("#") ? ref.slice(1) : ref;
  },
};

export function subjectKeyFor(owner: string, repo: string, ref: string): SubjectKey {
  return `${owner}/${repo}${ref}`;
}
