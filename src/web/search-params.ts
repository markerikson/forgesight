import { defineSearchParams } from "@timber-js/app/search-params";
import { parseAsString, parseAsStringLiteral } from "nuqs/server";
import { pathForSelection, selectionForPath } from "./paths.ts";
import { SECTIONS } from "./store/types.ts";
import type { UrlState } from "./store/view.ts";

/**
 * The inbox view's search params: `?section=&repo=`. The selection is the path (`/owner/repo/12`,
 * `/ws/owner/repo:ws:3`); `sel` is the older form of it, still read so old links work.
 */
export const inboxSearchParams = defineSearchParams({
  section: parseAsStringLiteral(SECTIONS),
  repo: parseAsString,
  sel: parseAsString,
});

const DEFAULT_SECTION = "waiting";

export function toUrlState(params: {
  section: UrlState["section"] | null;
  repo: string | null;
  sel: string | null;
}, pathSelection: string | null = null): UrlState {
  const state: UrlState = {};
  if (params.section) state.section = params.section;
  if (params.repo) state.repo = params.repo;
  const selectedKey = pathSelection ?? params.sel;
  if (selectedKey) state.selectedKey = selectedKey;
  return state;
}

/** The view a URL names: the selection from its path (or an old `?sel=`), section and repo from its search. */
export function parseUrlState(pathname: string, search: string): UrlState {
  return toUrlState(inboxSearchParams.parse(new URLSearchParams(search)), selectionForPath(pathname));
}

/** The URL (path and search) naming a view; the default section is left out. */
export function urlFor(view: {
  section: NonNullable<UrlState["section"]>;
  repo: string | null;
  selectedKey: string | null;
}): string {
  const search = inboxSearchParams.buildSearchParams({
    section: view.section === DEFAULT_SECTION ? null : view.section,
    repo: view.repo,
    sel: null,
  });
  const path = pathForSelection(view.selectedKey);
  return search === "" ? path : `${path}?${search}`;
}
