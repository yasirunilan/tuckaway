"use client";

import { useEffect, useEffectEvent, type RefObject } from "react";

/**
 * Calls `closed` when the dialog closes: on `close`, and on `toggle` to
 * closed, whichever arrives. One close can send both, so `closed` must be
 * safe to call twice. Chrome 158 often left `close` out after the first close
 * request in a page (USE-149). Both are listened for here rather than with
 * React's `onClose` and `onToggle`: React listens for `toggle` only on a
 * dialog it made in the browser, not on one it took over from the server's
 * HTML, as on a page loaded by its address.
 */
export function useDialogClosed(dialog: RefObject<HTMLDialogElement | null>, closed: (element: HTMLDialogElement) => void): void {
  const onClosed = useEffectEvent(closed);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const onClose = () => onClosed(element);
    const onToggle = (event: Event) => {
      if ((event as ToggleEvent).newState === "closed") onClosed(element);
    };
    element.addEventListener("close", onClose);
    element.addEventListener("toggle", onToggle);
    return () => {
      element.removeEventListener("close", onClose);
      element.removeEventListener("toggle", onToggle);
    };
  }, [dialog]);
}
