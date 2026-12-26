"use client";

import { createContext, use, useCallback, useEffect, useMemo, useReducer, useState, type Dispatch, type ReactNode } from "react";

import { forgetHome } from "@/lib/items/kept-home";
import { previewKeeper, type PreviewKeeper } from "@/lib/save/previews";
import { answerOf, sendSave } from "@/lib/save/send";
import { INITIAL_SAVE_STATE, saveReducer, type SaveAction, type SaveState, type Sending } from "@/lib/save/state";

// State shared by the Save button in the top bar, the add sheet and the list:
// whether the sheet is open and with what in it, and the items added in this
// visit, which the list shows at once without asking the server again. The
// rules are in src/lib/save/state.ts; this holds the value, and sends the
// saves whose rows it holds.

type SaveContextValue = {
  state: SaveState;
  dispatch: Dispatch<SaveAction>;
  previews: PreviewKeeper;
  /**
   * Sends the save of row `id`, whose row the state already holds, and tells
   * the state its answer. A save of an id still on its way is not sent
   * again, so a second press sends nothing.
   */
  send(id: string, sending: Sending, owner: string | null): void;
};

const SaveContext = createContext<SaveContextValue | null>(null);

/** `initial` exists for tests, which have no other way to start from a state that takes several steps to reach. */
export function SaveProvider({ children, initial = INITIAL_SAVE_STATE }: { children?: ReactNode; initial?: SaveState }) {
  const [state, dispatch] = useReducer(saveReducer, initial);
  // Image previews held in memory, let go when the state passes to another account.
  const [previews] = useState(() => previewKeeper((url) => URL.revokeObjectURL(url)));
  useEffect(() => previews.ownerIs(state.owner), [previews, state.owner]);
  // The ids whose save is on its way.
  const [onTheirWay] = useState(() => new Set<string>());
  const send = useCallback(
    (id: string, sending: Sending, owner: string | null) => {
      if (onTheirWay.has(id)) return;
      onTheirWay.add(id);
      void sendSave((input, init) => fetch(input, init), sending, owner).then((result) => {
        onTheirWay.delete(id);
        dispatch(answerOf(id, result, Date.now()));
      });
    },
    [onTheirWay],
  );
  // Once the page is out of date, home made again by Back draws nothing it kept (USE-193).
  const stale = state.stale;
  useEffect(() => {
    if (stale) forgetHome();
  }, [stale]);
  const value = useMemo(() => ({ state, dispatch, previews, send }), [state, previews, send]);
  return <SaveContext value={value}>{children}</SaveContext>;
}

export function useSave(): SaveContextValue {
  const value = use(SaveContext);
  if (!value) throw new Error("useSave must be used inside SaveProvider");
  return value;
}
