"use client";

import { createContext, use, useEffect, useMemo, useReducer, useState, type Dispatch, type ReactNode } from "react";

import { forgetHome } from "@/lib/items/kept-home";
import { previewKeeper, type PreviewKeeper } from "@/lib/save/previews";
import { INITIAL_SAVE_STATE, saveReducer, type SaveAction, type SaveState } from "@/lib/save/state";

// State shared by the Save button in the top bar, the add sheet and the list:
// whether the sheet is open and with what in it, and the items saved in this
// visit, which the list shows at once without asking the server again. The
// rules are in src/lib/save/state.ts; this only holds the value.

type SaveContextValue = { state: SaveState; dispatch: Dispatch<SaveAction>; previews: PreviewKeeper };

const SaveContext = createContext<SaveContextValue | null>(null);

/** `initial` exists for tests, which have no other way to start from a state that takes several steps to reach. */
export function SaveProvider({ children, initial = INITIAL_SAVE_STATE }: { children?: ReactNode; initial?: SaveState }) {
  const [state, dispatch] = useReducer(saveReducer, initial);
  // Image previews held in memory, let go when the state passes to another account.
  const [previews] = useState(() => previewKeeper((url) => URL.revokeObjectURL(url)));
  useEffect(() => previews.ownerIs(state.owner), [previews, state.owner]);
  // Once the page is out of date, home made again by Back draws nothing it kept (USE-193).
  const stale = state.stale;
  useEffect(() => {
    if (stale) forgetHome();
  }, [stale]);
  const value = useMemo(() => ({ state, dispatch, previews }), [state, previews]);
  return <SaveContext value={value}>{children}</SaveContext>;
}

export function useSave(): SaveContextValue {
  const value = use(SaveContext);
  if (!value) throw new Error("useSave must be used inside SaveProvider");
  return value;
}
