import type { Section } from "../../core/pipeline/types.ts";

/** Cache key of `getInbox`. The server seeds under the same key, so both build it here. */
export interface InboxArg {
  includeHidden: boolean;
}

export function inboxArgFor(section: Section): InboxArg {
  return { includeHidden: section === "hidden" };
}
