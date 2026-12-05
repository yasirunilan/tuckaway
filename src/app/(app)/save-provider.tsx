"use client";

import { createContext, use, useCallback, useMemo, useState, type ReactNode } from "react";

import type { ListItem } from "@/lib/items/summary";
import type { ShrunkImage } from "@/lib/save/shrink";

// State shared by the Save button in the top bar, the add sheet and the list:
// whether the sheet is open and with what in it, and the items saved in this
// visit, which the list shows at once without asking the server again.

export type ChosenImage = ShrunkImage & { previewUrl: string };

export type Draft = {
  /** The item id of the last attempt, kept so an unchanged retry repeats it. Null once the draft is edited. */
  id: string | null;
  text: string;
  image: ChosenImage | null;
  skipAi: boolean;
};

// The switch is off in every new draft: it is never remembered.
export const EMPTY_DRAFT: Draft = { id: null, text: "", image: null, skipAi: false };

export type Sheet = {
  open: boolean;
  /** Changes whenever the sheet is given new contents, so the form starts over from `draft`. */
  key: number;
  draft: Draft;
  error: string | null;
  /** A draft that failed while the sheet was open with a newer one. It is shown when that one closes. */
  waiting: { draft: Draft; error: string } | null;
};

type SaveContextValue = {
  sheet: Sheet;
  /** Open an empty sheet, from a Save button. */
  openFresh(): void;
  /** Close the sheet, whichever draft it holds. */
  close(): void;
  /** Close the sheet if it still holds the draft that was opened as `key`. */
  closeIf(key: number): void;
  /** Remove the error of the draft opened as `key`, as a new attempt starts. */
  clearError(key: number): void;
  /**
   * A save of the draft opened as `key` failed. If the sheet still shows that
   * draft, the error appears in it. If the sheet has closed, it opens again
   * with the draft. If it shows a newer draft, this one waits its turn.
   */
  fail(draft: Draft, key: number, error: string): void;
  added: ListItem[];
  addItem(item: ListItem): void;
  updateItem(id: string, change: Partial<ListItem>): void;
  removeItem(id: string): void;
  /** Read out by screen readers when it changes. */
  announcement: string;
  announce(text: string): void;
};

const SaveContext = createContext<SaveContextValue | null>(null);

export function SaveProvider({ children }: { children: ReactNode }) {
  const [sheet, setSheet] = useState<Sheet>({ open: false, key: 0, draft: EMPTY_DRAFT, error: null, waiting: null });
  const [added, setAdded] = useState<ListItem[]>([]);
  const [announcement, announce] = useState("");

  // Each of these decides from the sheet as it is at that moment, not as it
  // was when a save began: an upload can end long after the sheet has moved on.
  const openFresh = useCallback(() => setSheet((now) => ({ ...now, open: true, key: now.key + 1, draft: EMPTY_DRAFT, error: null })), []);
  const close = useCallback(
    () =>
      setSheet((now) => {
        if (now.waiting) return { open: true, key: now.key + 1, draft: now.waiting.draft, error: now.waiting.error, waiting: null };
        return now.open ? { ...now, open: false } : now;
      }),
    [],
  );
  const closeIf = useCallback(
    (key: number) =>
      setSheet((now) => {
        if (now.key !== key || !now.open) return now;
        if (now.waiting) return { open: true, key: now.key + 1, draft: now.waiting.draft, error: now.waiting.error, waiting: null };
        return { ...now, open: false };
      }),
    [],
  );
  const clearError = useCallback((key: number) => setSheet((now) => (now.key === key && now.error ? { ...now, error: null } : now)), []);
  const fail = useCallback(
    (draft: Draft, key: number, error: string) =>
      setSheet((now) => {
        if (now.open && now.key === key) return { ...now, error };
        if (!now.open) return { open: true, key: now.key + 1, draft, error, waiting: null };
        return { ...now, waiting: { draft, error } };
      }),
    [],
  );

  const addItem = useCallback((item: ListItem) => setAdded((now) => [item, ...now.filter((found) => found.id !== item.id)]), []);
  const updateItem = useCallback(
    (id: string, change: Partial<ListItem>) => setAdded((now) => now.map((found) => (found.id === id ? { ...found, ...change } : found))),
    [],
  );
  const removeItem = useCallback((id: string) => setAdded((now) => now.filter((found) => found.id !== id)), []);

  const value = useMemo(
    () => ({ sheet, openFresh, close, closeIf, clearError, fail, added, addItem, updateItem, removeItem, announcement, announce }),
    [sheet, openFresh, close, closeIf, clearError, fail, added, addItem, updateItem, removeItem, announcement],
  );
  return <SaveContext value={value}>{children}</SaveContext>;
}

export function useSave(): SaveContextValue {
  const value = use(SaveContext);
  if (!value) throw new Error("useSave must be used inside SaveProvider");
  return value;
}
