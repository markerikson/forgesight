"use client";

import { Suspense, useEffect } from "react";
import { HelpOverlay } from "./components/HelpOverlay.tsx";
import { Preview, PreviewLoading } from "./components/Preview.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { SnoozeMenu } from "./components/SnoozeMenu.tsx";
import { StatusBar } from "./components/StatusBar.tsx";
import { ThreadList } from "./components/ThreadList.tsx";
import { Toast } from "./components/Toast.tsx";
import { useFocusNewSetting } from "./hooks/useFocusNewSetting.ts";
import { useKeyboardNav } from "./hooks/useKeyboardNav.ts";
import { useTabBadge } from "./hooks/useTabBadge.ts";
import { useUrlState } from "./hooks/useUrlState.ts";
import { useAppStore } from "./store/hooks.ts";
import { startEvents } from "./store/events.ts";
import type { AppStore } from "./store/index.ts";
import type { AppSeedEntry } from "./store/seed.ts";
import { SeedQueries } from "./store/StoreProvider.tsx";
import { type UrlState, urlStateRestored } from "./store/view.ts";
import styles from "./InboxApp.module.css";

interface Props {
  /** The view the page URL named when the server rendered it. */
  url: UrlState;
  /** The selected subject's detail, streamed after the list. */
  subject: readonly AppSeedEntry[];
}

/**
 * The URL a store starts from. Later renders of the page (Back/Forward, `router.refresh()`) bring the URL they were
 * rendered for, but by then the store owns the view and `useUrlState` follows history itself.
 */
const restored = new WeakSet<AppStore>();

export function InboxApp({ url, subject }: Props) {
  const store = useAppStore();
  if (!restored.has(store)) {
    restored.add(store);
    store.dispatch(urlStateRestored(url));
  }
  useEffect(() => startEvents(store), [store]);
  useKeyboardNav();
  useUrlState();
  useTabBadge();
  useFocusNewSetting();
  return (
    <div className={styles.app}>
      <Sidebar />
      <ThreadList />
      <Suspense fallback={<PreviewLoading />}>
        <SeedQueries entries={subject}>
          <Preview />
        </SeedQueries>
      </Suspense>
      <StatusBar />
      <HelpOverlay />
      <SnoozeMenu />
      <Toast />
    </div>
  );
}
