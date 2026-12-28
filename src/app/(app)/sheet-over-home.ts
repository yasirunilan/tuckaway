import { useSyncExternalStore } from "react";

import { useSave } from "./save-provider";

// Whether a sheet is open over home: the add sheet, or the one a row's
// Delete opens. It makes the rest of home inert, so a line that one of home's
// live regions says then is lost (USE-359). The rows hold their own sheet
// (row-delete.tsx), and the add sheet's region is outside them, so the rows
// tell it here.
let rowSheet = false;
const watchers = new Set<() => void>();

/** A row's Delete sheet has opened or closed. */
export function noteRowSheet(open: boolean): void {
  if (rowSheet === open) return;
  rowSheet = open;
  for (const watcher of watchers) watcher();
}

function watch(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => {
    watchers.delete(watcher);
  };
}

/** Whether the add sheet, or a row's Delete sheet, is open over home. */
export function useSheetOverHome(): boolean {
  const { state } = useSave();
  const row = useSyncExternalStore(
    watch,
    () => rowSheet,
    () => false,
  );
  return state.open || row;
}
