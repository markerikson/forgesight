import { configureStore } from "@reduxjs/toolkit";
import type { InboxPayload, SubjectDetail } from "../../core/index.ts";
import type { StatusPayload } from "../../server/handlers/status.ts";
import { api } from "./api.ts";
import { type UrlState, inboxArgFor, initialViewState, urlStateRestored, viewSlice } from "./view.ts";

export interface InitialData {
  status: StatusPayload;
  /** The view the page URL named when the server rendered it. */
  url?: UrlState | undefined;
  /** Rendered by the server for the URL's section. */
  inbox?: InboxPayload | undefined;
  /** Rendered by the server for the URL's selected subject. */
  subject?: SubjectDetail | null | undefined;
}

/** One store per browser tab, seeded with what the server rendered so the first paint needs no fetch. */
export function makeStore(initial: InitialData) {
  const store = configureStore({
    reducer: { [api.reducerPath]: api.reducer, [viewSlice.reducerPath]: viewSlice.reducer },
    middleware: (gDM) => gDM().concat(api.middleware),
  });
  const url = initial.url ?? {};
  store.dispatch(urlStateRestored(url));
  store.dispatch(api.util.upsertQueryEntries([{ endpointName: "getStatus", arg: undefined, value: initial.status }]));
  if (initial.inbox) {
    const arg = inboxArgFor(url.section ?? initialViewState.section);
    store.dispatch(api.util.upsertQueryEntries([{ endpointName: "getInbox", arg, value: initial.inbox }]));
  }
  if (initial.subject && url.selectedKey) {
    store.dispatch(
      api.util.upsertQueryEntries([{ endpointName: "getSubject", arg: url.selectedKey, value: initial.subject }]),
    );
  }
  return store;
}


export type AppStore = ReturnType<typeof makeStore>;
export type RootState = ReturnType<AppStore["getState"]>;
export type AppDispatch = AppStore["dispatch"];
