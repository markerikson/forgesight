import { setupListeners } from "@reduxjs/toolkit/query";
import type { AppDispatch } from "./index.ts";

/**
 * RTK Query's focus and online listeners, except that a focus only refetches after the tab lost
 * focus. The first focus after load would refetch what the server just rendered; the event stream
 * covers changes from then on. Focus and visibility events arriving together refetch once.
 */
export function setupTabListeners(dispatch: AppDispatch): () => void {
  return setupListeners(dispatch, (dispatch, { onFocus, onFocusLost, onOnline, onOffline }) => {
    let away = false;
    const leave = () => {
      if (away) return;
      away = true;
      dispatch(onFocusLost());
    };
    const back = () => {
      if (!away) return;
      away = false;
      dispatch(onFocus());
    };
    const visibility = () => (document.visibilityState === "visible" ? back() : leave());
    const online = () => dispatch(onOnline());
    const offline = () => dispatch(onOffline());
    window.addEventListener("blur", leave);
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    return () => {
      window.removeEventListener("blur", leave);
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
    };
  });
}
