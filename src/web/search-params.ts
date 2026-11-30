import { defineSearchParams } from "@timber-js/app/search-params";
import { parseAsString, parseAsStringLiteral } from "nuqs/server";
import { SECTIONS } from "./store/types.ts";
import type { UrlState } from "./store/view.ts";

/** The inbox view's URL state: `?section=&repo=&sel=`. Read on the server and in the browser. */
export const inboxSearchParams = defineSearchParams({
  section: parseAsStringLiteral(SECTIONS),
  repo: parseAsString,
  sel: parseAsString,
});

export function toUrlState(params: { section: UrlState["section"] | null; repo: string | null; sel: string | null }): UrlState {
  const state: UrlState = {};
  if (params.section) state.section = params.section;
  if (params.repo) state.repo = params.repo;
  if (params.sel) state.selectedKey = params.sel;
  return state;
}

export function parseUrlState(search: string): UrlState {
  return toUrlState(inboxSearchParams.parse(new URLSearchParams(search)));
}
