import { useEffect } from "react";
import { useAppStore } from "../store/hooks.ts";
import { takeHistoryPush } from "../store/history.ts";
import { restoreHistory, selectSelectedRow, type ViewRootState } from "../store/view.ts";
import { parseUrlState, urlFor } from "../search-params.ts";

/** The URL naming the store's view: the selected subject or workstream as the path, section and repo as search. */
export function urlForState(state: ViewRootState): string {
  return urlFor({
    section: state.view.section,
    repo: state.view.repo,
    selectedKey: selectSelectedRow(state)?.key ?? state.view.selectedKey,
  });
}

function currentUrl(): string {
  return `${window.location.pathname}${window.location.search}`;
}

/**
 * Mirrors section, repo and selection into the URL. The server already rendered the view the URL
 * names, so this only writes: a click that navigates adds a history entry, other changes replace the
 * current one. Back and Forward restore the entry's view.
 *
 * Writes go through `history.pushState`/`replaceState`, which Timber treats as shallow even when the
 * path changes: no server render, and Back/Forward to the entry does not fetch it.
 */
export function useUrlState(): void {
  const store = useAppStore();

  useEffect(() => {
    let last = currentUrl();
    const sync = () => {
      const url = urlForState(store.getState());
      if (url === last) return;
      last = url;
      if (takeHistoryPush()) window.history.pushState(null, "", url);
      else window.history.replaceState(window.history.state, "", url);
    };
    const onPopState = () => {
      last = currentUrl();
      store.dispatch(restoreHistory(parseUrlState(window.location.pathname, window.location.search)));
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
