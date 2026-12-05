import type { ListItem } from "@/lib/items/summary";

import type { SaveOutcome } from "./client";
import type { ShrunkImage } from "./shrink";

// Everything the add sheet and the list share, as one value changed by one
// pure function. It lives above the page, so it outlasts a change of page;
// what it must never outlast is a change of account. Every row and every
// draft in it belongs to `owner`, and `claim` empties it when someone else's
// list arrives. It is held in memory only and never written to storage.

export type ChosenImage = ShrunkImage & { previewUrl: string };

export type Draft = {
  /** The item id of the last attempt, kept so an unchanged retry repeats it. Null once the draft is edited. */
  id: string | null;
  text: string;
  image: ChosenImage | null;
  skipAi: boolean;
};

/** Why a save did not happen. The sheet turns each into its own words. */
export type SaveError = Exclude<SaveOutcome, "saved">;

// The switch is off in every new draft: it is never carried from one save to the next.
export const EMPTY_DRAFT: Draft = { id: null, text: "", image: null, skipAi: false };

/** Nothing typed, nothing chosen, switch off: there is nothing to keep. */
export function isEmptyDraft(draft: Draft): boolean {
  return draft.text.trim() === "" && draft.image === null && !draft.skipAi;
}

export type SaveState = {
  /** Whose rows and drafts these are. Null until the first list arrives. */
  owner: string | null;
  open: boolean;
  /** Changes whenever the sheet is given new contents, so the form starts over from `draft`. */
  key: number;
  /** Results for a draft opened under a key below this one are dropped: they belong to an account that has left. */
  floor: number;
  /** What the sheet opens with. While it is closed, this is the draft it was closed with, if that had anything in it. */
  draft: Draft;
  error: SaveError | null;
  /** A draft that failed while the sheet was open with a newer one. It is shown when that one closes. */
  waiting: { draft: Draft; error: SaveError } | null;
  /** Items saved in this visit, newest first. */
  added: ListItem[];
  /** Read out by screen readers when it changes. */
  announcement: string;
  /**
   * The server has said the session now belongs to another account than this
   * page was drawn for. The page shows no items from then on and saves
   * nothing more until it is loaded again.
   */
  stale: boolean;
};

export const INITIAL_SAVE_STATE: SaveState = {
  owner: null,
  open: false,
  key: 0,
  floor: 0,
  draft: EMPTY_DRAFT,
  error: null,
  waiting: null,
  added: [],
  announcement: "",
  stale: false,
};

export type SaveAction =
  | { type: "claim"; owner: string }
  | { type: "open" }
  /** `draft` is what is in the sheet as it closes. Left out, the sheet closes with what it opened with. */
  | { type: "close"; draft?: Draft }
  /** The draft opened under `key` was saved: the sheet closes and keeps nothing. */
  | { type: "close_if"; key: number }
  | { type: "clear_error"; key: number }
  | { type: "fail"; key: number; draft: Draft; error: SaveError }
  | { type: "add"; key: number; item: ListItem; announce: string }
  | { type: "update"; key: number; id: string; change: Partial<ListItem>; announce: string }
  | { type: "remove"; id: string }
  | { type: "account_changed" };

/**
 * The same words twice in a row would not be read out the second time,
 * because nothing changed. A trailing no-break space makes the second one a
 * change that cannot be seen or heard.
 */
function announce(now: string, text: string): string {
  return now === text ? `${text}\u00a0` : text;
}

function reopenWaiting(now: SaveState): SaveState | null {
  if (!now.waiting) return null;
  return { ...now, open: true, key: now.key + 1, draft: now.waiting.draft, error: now.waiting.error, waiting: null };
}

/** Every row held is let go, and none is taken in again. The sheet and its draft are left as they are. */
function goStale(now: SaveState): SaveState {
  return now.stale && now.added.length === 0 ? now : { ...now, stale: true, added: [], announcement: "" };
}

export function saveReducer(now: SaveState, action: SaveAction): SaveState {
  switch (action.type) {
    case "claim": {
      if (now.owner === action.owner) return now;
      // The first list of this visit: what was saved while it loaded stays.
      if (now.owner === null) return { ...now, owner: action.owner };
      // Another account. Nothing of the last one is kept, and nothing still
      // on its way for it will be let in.
      return { ...INITIAL_SAVE_STATE, owner: action.owner, key: now.key + 1, floor: now.key + 1 };
    }
    case "open":
      // With the draft the sheet was last closed with, or an empty one.
      return now.open ? now : { ...now, open: true, key: now.key + 1, error: null };
    case "close": {
      if (!now.open) return reopenWaiting(now) ?? now;
      // Closing does not discard: a draft with anything in it is kept for the
      // next time the sheet opens. It is kept here, so it goes when the
      // account does.
      const left = action.draft ?? now.draft;
      const kept: SaveState = { ...now, open: false, error: null, draft: isEmptyDraft(left) ? EMPTY_DRAFT : left };
      return reopenWaiting(kept) ?? kept;
    }
    case "close_if": {
      if (now.key !== action.key || !now.open) return now;
      const closed: SaveState = { ...now, open: false, error: null, draft: EMPTY_DRAFT };
      return reopenWaiting(closed) ?? closed;
    }
    case "clear_error":
      return now.key === action.key && now.error ? { ...now, error: null } : now;
    case "fail": {
      if (action.key < now.floor) return now;
      const base = action.error === "account_changed" ? goStale(now) : now;
      // Still showing that draft: the error appears in it.
      if (base.open && base.key === action.key) return { ...base, error: action.error };
      // The sheet has closed: it opens again with everything still in it.
      if (!base.open) return { ...base, open: true, key: base.key + 1, draft: action.draft, error: action.error, waiting: null };
      // Busy with a newer draft: this one waits its turn.
      return { ...base, waiting: { draft: action.draft, error: action.error } };
    }
    case "add":
      if (action.key < now.floor || now.stale) return now;
      return { ...now, added: [action.item, ...now.added.filter((item) => item.id !== action.item.id)], announcement: announce(now.announcement, action.announce) };
    case "update":
      if (action.key < now.floor || now.stale || !now.added.some((item) => item.id === action.id)) return now;
      return {
        ...now,
        added: now.added.map((item) => (item.id === action.id ? { ...item, ...action.change } : item)),
        announcement: announce(now.announcement, action.announce),
      };
    case "remove":
      return now.added.some((item) => item.id === action.id) ? { ...now, added: now.added.filter((item) => item.id !== action.id) } : now;
    case "account_changed":
      return goStale(now);
  }
}

/**
 * The rows saved in this visit that may be shown to `owner`. Rows held for
 * anyone else are never returned, also in the moment before `claim` has
 * emptied them.
 */
export function addedFor(state: SaveState, owner: string): ListItem[] {
  if (state.stale) return [];
  return state.owner === null || state.owner === owner ? state.added : [];
}
