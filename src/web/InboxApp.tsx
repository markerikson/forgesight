"use client";

import { useEffect, useState } from "react";
import { Provider } from "react-redux";
import { HelpOverlay } from "./components/HelpOverlay.tsx";
import { Preview } from "./components/Preview.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { SnoozeMenu } from "./components/SnoozeMenu.tsx";
import { StatusBar } from "./components/StatusBar.tsx";
import { ThreadList } from "./components/ThreadList.tsx";
import { Toast } from "./components/Toast.tsx";
import { useKeyboardNav } from "./hooks/useKeyboardNav.ts";
import { useTabBadge } from "./hooks/useTabBadge.ts";
import { useUrlState } from "./hooks/useUrlState.ts";
import { startEvents } from "./store/events.ts";
import { type InitialData, makeStore } from "./store/index.ts";
import { setupTabListeners } from "./store/listeners.ts";
import styles from "./InboxApp.module.css";

interface Props {
  initial: InitialData;
}

export function InboxApp({ initial }: Props) {
  const [store] = useState(() => makeStore(initial));
  useEffect(() => setupTabListeners(store.dispatch), [store]);
  useEffect(() => startEvents(store), [store]);
  return (
    <Provider store={store}>
      <Inbox />
    </Provider>
  );
}

function Inbox() {
  useKeyboardNav();
  useUrlState();
  useTabBadge();
  return (
    <div className={styles.app}>
      <Sidebar />
      <ThreadList />
      <Preview />
      <StatusBar />
      <HelpOverlay />
      <SnoozeMenu />
      <Toast />
    </div>
  );
}
