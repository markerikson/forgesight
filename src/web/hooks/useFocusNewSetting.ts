import { useEffect } from "react";
import { useAppStore } from "../store/hooks.ts";
import { focusNewSet } from "../store/view.ts";

const STORAGE_KEY = "forgesight.focusNew";

function readSetting(): boolean | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === null ? null : value === "true";
  } catch {
    return null;
  }
}

function saveSetting(value: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(value));
  } catch {
    // Storage can be unavailable (private mode, quota); the setting then lasts for this tab only.
  }
}

/**
 * Loads the "new only" setting from localStorage after hydration, and saves it when it changes.
 * The server renders with the default (on).
 */
export function useFocusNewSetting(): void {
  const store = useAppStore();
  useEffect(() => {
    const stored = readSetting();
    if (stored !== null) store.dispatch(focusNewSet(stored));
    let last = store.getState().view.focusNew;
    return store.subscribe(() => {
      const value = store.getState().view.focusNew;
      if (value === last) return;
      last = value;
      saveSetting(value);
    });
  }, [store]);
}
