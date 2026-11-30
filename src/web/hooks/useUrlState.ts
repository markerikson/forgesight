import { useEffect } from "react";
import { useAppStore } from "../store/hooks.ts";
import { takeHistoryPush } from "../store/history.ts";
import { restoreHistory, selectSelectedRow, type ViewRootState } from "../store/view.ts";
import { inboxSearchParams, parseUrlState } from "../search-params.ts";

export function urlSearchFor(state: ViewRootState): string {
  const sel = selectSelectedRow(state)?.key ?? state.view.selectedKey;
  // buildSearchParams writes a null value as the string "null", so absent values are left out.
  return `?${inboxSearchParams.buildSearchParams({
    section: state.view.section,
    ...(state.view.repo ? { repo: state.view.repo } : {}),
    ...(sel ? { sel } : {}),
  })}`;
}

/**
 * Mirrors section, repo and selection into the URL. The server already rendered the view the URL
 * names, so this only writes: a click that navigates adds a history entry, other changes replace the
 * current one. Back and Forward restore the entry's view.
 */
export function useUrlState(): void {
  const store = useAppStore();

  useEffect(() => {
    let last = window.location.search;
    const sync = () => {
      const search = urlSearchFor(store.getState());
      if (search === last) return;
      last = search;
      const url = `${window.location.pathname}${search}`;
      if (takeHistoryPush()) window.history.pushState(null, "", url);
      else window.history.replaceState(window.history.state, "", url);
    };
    const onPopState = () => {
      last = window.location.search;
      store.dispatch(restoreHistory(parseUrlState(window.location.search)));
    };
    sync();
    const unsubscribe = store.subscribe(sync);
    window.addEventListener("popstate", onPopState);
    return () => {
      unsubscribe();
      window.removeEventListener("popstate", onPopState);
    };
  }, [store]);
}
