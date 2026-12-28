import type { ListItem } from "@/lib/items/summary";

import { rankOf } from "@/lib/settings/version";

import type { ImageSave, SaveFailure, TextSave } from "./client";
import type { ShrunkImage } from "./shrink";

// Everything the add sheet and the list share, as one value changed by one
// pure function. It lives above the page, so it outlasts a change of page;
// what it must never outlast is a change of account. Every row and every
// draft in it belongs to `owner`, and `claim` empties it when someone else's
// list arrives. It is held in memory only and never written to storage.
//
// Since USE-172 every save shows its row at the tap, "Saving…", and the
// sheet closes. The row says "Saved" only once the server has the item, and
// a save that fails leaves the row where it was, "Not saved", with what was
// sent kept for "Try again" (docs/DESIGN.md, "Saving feels instant
// (USE-172)"). Until a later change keeps such rows on the device, they live
// here only, so a reload or a new sign-in loses them; a press that finds the
// page can no longer keep them brings each back in the sheet first. A sheet
// that came back that way is the one exception to the tap: its Save keeps it
// open until the answer, so that nothing in it is lost unseen.

export type ChosenImage = ShrunkImage & { previewUrl: string };

export type Draft = {
  /** The item id of the last attempt, kept so an unchanged retry repeats it. Null once the draft is edited. */
  id: string | null;
  text: string;
  image: ChosenImage | null;
  /**
   * Where the owner put the "Don't analyze" switch for this item. Null while
   * they have not touched it: the switch then follows the owner's setting.
   */
  skipAiChoice: boolean | null;
};

export type SubmittedDraft = Draft & { id: string };

/** Why a save did not happen. */
export type SaveError = SaveFailure;

/**
 * What a press can find that this page can't get past: the browser is signed
 * in to another account now, or the person was signed out, which until rows
 * are kept on the device means signing in again loses the page. Each draft
 * that isn't saved then comes back in the sheet before the step that loses it
 * ("Copy first"), with the sheet's words for the case.
 */
export type SheetError = "account_changed" | "signed_out";

/** Why a row stays "Not saved". Never one of the sheet's: those bring the draft back in the sheet. */
export type RowError = Exclude<SaveError, SheetError>;

/** A draft that comes back in the sheet, with why it isn't saved. */
export type Waiting = { draft: SubmittedDraft; error: SaveError };

/** Exactly what a save sends, so that "Try again" sends the same again, its item id included. */
export type Sending = { kind: "text"; input: TextSave } | { kind: "image"; input: ImageSave };

/** A row added in this visit that the server has not stored yet. */
export type Attempt = {
  /** What was in the sheet when it was sent, its id included: what comes back in the sheet for copy first. */
  draft: SubmittedDraft;
  sending: Sending;
  /** Whether the sheet's switch showed "Don't analyze" on: the saved row's state when the reply doesn't say. */
  quiet: boolean;
  /** Why it isn't saved. Null while it is on its way. */
  error: RowError | null;
  /**
   * Whatever its answer, unless it is saved, it comes back in the sheet: it
   * was on its way when a press found the person signed out, or it was sent
   * from a sheet that came back.
   */
  joins: boolean;
  /**
   * Sent from a sheet that came back to copy first, which stays open until
   * the answer: that sheet's key, and the row to show once it is saved. Null
   * for a save whose row shows at the tap.
   */
  sheet: { key: number; item: ListItem } | null;
};

// How many saves this document has made. A row a save adds carries its
// number (`ListItem.savedHere`), which orders it among this visit's saves
// where the device's clock, its only time, can't.
let savesMade = 0;

/** The next save's number in this document, counting from 1. */
export function nextSaveNumber(): number {
  savesMade += 1;
  return savesMade;
}

// The switch is untouched in every new draft: a choice is never carried from one save to the next.
export const EMPTY_DRAFT: Draft = { id: null, text: "", image: null, skipAiChoice: null };

/**
 * Nothing typed, nothing chosen, the switch not turned on by hand: there is
 * nothing to keep. A switch that is on only because of the setting is not
 * something the owner put in the draft.
 */
export function isEmptyDraft(draft: Draft): boolean {
  return draft.text.trim() === "" && draft.image === null && draft.skipAiChoice !== true;
}

// The add sheet's "Don't analyze" switch and the owner's "Don't analyze new
// items" setting. `setting` is what the page was told when it loaded: true,
// false, or null when it could not be read. The server applies the setting
// as it is at the moment of saving, so the page only needs it to draw the
// switch and to know when the owner overrode it.

/** Whether the sheet's switch shows on. Off when the setting is not known. */
export function sheetSkipAi(choice: boolean | null, setting: boolean | null): boolean {
  return choice ?? setting === true;
}

/**
 * What the sheet sends as `skipAi`.
 * - The switch shows on: true.
 * - The owner turned it off while the setting was on: false, the one case
 *   that asks for analysis against the setting.
 * - Otherwise nothing, and the server applies the setting as it is then. A
 *   tab drawn before the setting was turned on elsewhere therefore saves
 *   "don't analyze" (threat 102).
 */
export function wireSkipAi(choice: boolean | null, setting: boolean | null): boolean | undefined {
  if (sheetSkipAi(choice, setting)) return true;
  if (choice === false && setting === true) return false;
  return undefined;
}

/** The sheet's second helper line under the switch, or null for none. Wording in docs/DESIGN.md. */
export function sheetSkipAiNote(choice: boolean | null, setting: boolean | null): string | null {
  if (setting !== true) return null;
  return choice === false ? "This item will be analyzed. Your setting stays on." : "On because of your setting for new items.";
}

/** One line for the add sheet's live region, about one item. */
export type News = {
  id: string;
  words: string;
  /**
   * Which answer this is, if it is one: an answer may wait to be said
   * (src/app/(app)/answer-region.ts). Null for what a press says, such as
   * "Saving…", and for the "Saved." that closes a sheet that came back:
   * those are said at once.
   */
  answer: "saved" | "failed" | null;
};

// Enough for every line that can come before the region is next drawn. A
// failure is kept however many come after it: it may still wait to be said.
const NEWS_KEPT = 20;

export type SaveState = {
  /** Whose rows and drafts these are. Null until the first list arrives. */
  owner: string | null;
  /**
   * The newest "Don't analyze new items" the page has been told, for whom,
   * and when the server last changed it. Null value: not known.
   */
  setting: { owner: string; skipAiByDefault: boolean | null; updatedAt: string | null } | null;
  open: boolean;
  /** Changes whenever the sheet is given new contents, so the form starts over from `draft`. */
  key: number;
  /** A save sent from a draft opened under a key below this one is dropped: it belongs to an account that has left. */
  floor: number;
  /** What the sheet opens with. While it is closed, this is the draft it was closed with, if that had anything in it. */
  draft: Draft;
  /** Why the draft in the sheet came back unsaved (copy first), or why its save from there was refused. */
  error: SaveError | null;
  /** The sheet shown came back to copy first: its Save keeps it open until the answer. */
  back: boolean;
  /** Drafts that come back in the sheet after the one shown, in turn, each with its words. */
  waiting: Waiting[];
  /** The rows added in this visit, newest first: saving, not saved, or saved. */
  added: ListItem[];
  /** The save of each row in `added` the server has not stored, by item id, and of saves sent from a page out of date. */
  attempts: ReadonlyMap<string, Attempt>;
  /** The newest line for screen readers. Empty when there is nothing to say any more. */
  announcement: string;
  /**
   * The newest lines, `announcement` last, so that none is lost when two come
   * at once. The answer "Saved." is only here while no add sheet has opened
   * since: as that one closes, it would sound like the answer for what was
   * just typed (USE-359).
   */
  news: readonly News[];
  /**
   * The server has said the session now belongs to another account than this
   * page was drawn for. The page shows no items from then on, and nothing
   * from this page is shown as saved, until it is loaded again.
   */
  stale: boolean;
};

const NO_ATTEMPTS: ReadonlyMap<string, Attempt> = new Map();

export const INITIAL_SAVE_STATE: SaveState = {
  owner: null,
  setting: null,
  open: false,
  key: 0,
  floor: 0,
  draft: EMPTY_DRAFT,
  error: null,
  back: false,
  waiting: [],
  added: [],
  attempts: NO_ATTEMPTS,
  announcement: "",
  news: [],
  stale: false,
};

export type SaveAction =
  | { type: "claim"; owner: string }
  /**
   * The server said what `owner`'s "Don't analyze new items" is, as of
   * `updatedAt`: when a page was drawn, or when it was changed. A page shown
   * again by Back says it again, with what it was first drawn with.
   */
  | { type: "setting"; owner: string; skipAiByDefault: boolean | null; updatedAt: string | null }
  | { type: "open" }
  /** `draft` is what is in the sheet as it closes. Left out, the sheet closes with what it opened with. */
  | { type: "close"; draft?: Draft }
  /**
   * The draft opened under `key` is sent: its row, `item`, shows at once,
   * saving, and that sheet closes and keeps nothing. A sheet that came back
   * to copy first stays open instead, saving, and the row shows once the
   * server has the item.
   */
  | { type: "start"; key: number; item: ListItem; draft: SubmittedDraft; sending: Sending; quiet: boolean }
  /** The server has the item. `skipAi`: whether it stored it as "don't analyze", null when the reply didn't say. */
  | { type: "saved"; id: string; skipAi: boolean | null }
  /** The save failed. `announce`: "Not saved." and the reason, in words, for a row that stays. */
  | { type: "fail"; id: string; error: SaveError; announce: string }
  /** "Try again": the row goes back to saving, and the same save is sent again. */
  | { type: "retry"; id: string }
  /** "Discard": a row that isn't saved goes, with what was sent. */
  | { type: "discard"; id: string }
  | { type: "account_changed" };

/**
 * The same words twice in a row would not be read out the second time,
 * because nothing changed. A trailing no-break space makes the second one a
 * change that cannot be seen or heard.
 */
export function announce(now: string, text: string): string {
  return now === text ? `${text}\u00a0` : text;
}

/** `words` are said of item `id`, after what was said before. */
function say(now: SaveState, id: string, words: string, answer: News["answer"] = null): Pick<SaveState, "announcement" | "news"> {
  const announcement = announce(now.announcement, words);
  const news: News[] = [...now.news, { id, words: announcement, answer }];
  return { announcement, news: news.filter((line, at) => at >= news.length - NEWS_KEPT || line.answer === "failed") };
}

/**
 * "Saved." for item `id`: an answer, or, when it closes the sheet that
 * waited for it (`closes`), said at once. Not said at all while a sheet is
 * open for something else.
 */
function savedNews(now: SaveState, id: string, closes = false): Partial<Pick<SaveState, "announcement" | "news">> {
  return now.open ? {} : say(now, id, "Saved.", closes ? null : "saved");
}

/** The lines that outlast the add sheet opening: every one but an earlier "Saved.". */
const outlastSheet = (news: readonly News[]) => news.filter(({ answer }) => answer !== "saved");

function without(attempts: ReadonlyMap<string, Attempt>, ids: readonly string[]): ReadonlyMap<string, Attempt> {
  if (!ids.some((id) => attempts.has(id))) return attempts;
  const kept = new Map(attempts);
  for (const id of ids) kept.delete(id);
  return kept;
}

function reopenWaiting(now: SaveState): SaveState | null {
  const [next, ...rest] = now.waiting;
  if (!next) return null;
  return { ...now, open: true, key: now.key + 1, draft: next.draft, error: next.error, back: true, waiting: rest, news: outlastSheet(now.news) };
}

/** The sheet shows what waits next, if it is closed. */
function showWaiting(now: SaveState): SaveState {
  return now.open ? now : (reopenWaiting(now) ?? now);
}

/**
 * Copy first: each of `drafts` comes back in the sheet in turn, after any
 * already waiting, with the words for `error`. The first opens now if the
 * sheet is closed; if it is open, they wait until it closes.
 */
function bringBack(now: SaveState, drafts: readonly SubmittedDraft[], error: SheetError): SaveState {
  if (drafts.length === 0) return now;
  return showWaiting({ ...now, waiting: [...now.waiting, ...drafts.map((draft) => ({ draft, error }))] });
}

/** The rows that aren't saved, newest first: out of the list, with their drafts, for copy first. */
function takeNotSaved(now: SaveState): { rest: SaveState; drafts: SubmittedDraft[] } {
  const ids = now.added.filter((item) => (now.attempts.get(item.id)?.error ?? null) !== null).map((item) => item.id);
  const drafts = ids.map((id) => now.attempts.get(id)!.draft);
  const gone = new Set(ids);
  return { rest: { ...now, added: now.added.filter((item) => !gone.has(item.id)), attempts: without(now.attempts, ids) }, drafts };
}

/**
 * The page is out of date. No row is drawn from now on, for either account,
 * and every row that isn't saved comes back in the sheet first. A save still
 * on its way comes back too when it fails, and is dropped when it is saved.
 */
function goStale(now: SaveState): SaveState {
  if (now.stale) return now;
  const { rest, drafts } = takeNotSaved(now);
  return bringBack({ ...rest, stale: true, added: [], announcement: "", news: [] }, drafts, "account_changed");
}

/**
 * The person was signed out, and until rows are kept on the device, signing
 * in again loses everything here. Every row that isn't saved comes back in
 * the sheet first, after `first`, and so does every save still on its way
 * once its answer is a failure.
 */
function signedOut(now: SaveState, first: readonly SubmittedDraft[]): SaveState {
  const { rest, drafts } = takeNotSaved(now);
  const attempts = new Map([...rest.attempts].map(([id, attempt]) => [id, attempt.error === null ? { ...attempt, joins: true } : attempt]));
  return bringBack({ ...rest, attempts }, [...first, ...drafts], "signed_out");
}

/** Whether the sheet shown waits for its own save: one that came back to copy first, after its Save. */
export function sheetSaving(state: SaveState): boolean {
  if (!state.open || !state.back) return false;
  for (const attempt of state.attempts.values()) if (attempt.error === null && attempt.sheet?.key === state.key) return true;
  return false;
}

/**
 * The save of a sheet that came back was refused. Still shown, the sheet
 * says why in place, as it did before USE-172. Closed meanwhile, it comes
 * back next, with those words. Either way the refusal then means for the
 * rest of the page what it means for a row.
 */
function failInSheet(now: SaveState, draft: SubmittedDraft, key: number, error: SaveError): SaveState {
  const shown = now.open && now.key === key;
  const placed: SaveState = shown ? { ...now, error } : { ...now, waiting: [{ draft, error }, ...now.waiting] };
  const after = error === "account_changed" ? goStale(placed) : error === "signed_out" ? signedOut(placed, []) : placed;
  return showWaiting(after);
}

export function saveReducer(now: SaveState, action: SaveAction): SaveState {
  switch (action.type) {
    case "claim": {
      if (now.owner === action.owner) return now;
      // The first list of this visit: what was added while it loaded stays.
      if (now.owner === null) return { ...now, owner: action.owner, setting: now.setting?.owner === action.owner ? now.setting : null };
      // Another account. Nothing of the last one is kept, and nothing still
      // on its way for it will be let in.
      const setting = now.setting?.owner === action.owner ? now.setting : null;
      return { ...INITIAL_SAVE_STATE, owner: action.owner, setting, key: now.key + 1, floor: now.key + 1 };
    }
    case "setting":
      // Never taken in for an account other than the one the rows are held for.
      if (now.stale || (now.owner !== null && now.owner !== action.owner)) return now;
      // A value never replaces a newer one. Not known is oldest of all; no row comes next.
      if (now.setting?.owner === action.owner && rankOf(action.skipAiByDefault, action.updatedAt) <= rankOf(now.setting.skipAiByDefault, now.setting.updatedAt)) {
        return now;
      }
      return { ...now, setting: { owner: action.owner, skipAiByDefault: action.skipAiByDefault, updatedAt: action.updatedAt } };
    case "open":
      // With the draft the sheet was last closed with, or an empty one.
      return now.open ? now : { ...now, open: true, key: now.key + 1, error: null, back: false, news: outlastSheet(now.news) };
    case "close": {
      if (!now.open) return reopenWaiting(now) ?? now;
      // Closing does not discard: a draft with anything in it is kept for the
      // next time the sheet opens. It is kept here, so it goes when the
      // account does.
      const left = action.draft ?? now.draft;
      const kept: SaveState = { ...now, open: false, error: null, back: false, draft: isEmptyDraft(left) ? EMPTY_DRAFT : left };
      return reopenWaiting(kept) ?? kept;
    }
    case "start": {
      if (action.key < now.floor) return now;
      // A sheet that came back to copy first stays open, saving, until the
      // answer; its words go meanwhile. A second press sends nothing.
      if (now.back && now.open && now.key === action.key) {
        if (sheetSaving(now)) return now;
        const sent: Attempt = { draft: action.draft, sending: action.sending, quiet: action.quiet, error: null, joins: true, sheet: { key: action.key, item: action.item } };
        return { ...now, error: null, attempts: new Map(now.attempts).set(action.item.id, sent) };
      }
      const attempt: Attempt = { draft: action.draft, sending: action.sending, quiet: action.quiet, error: null, joins: false, sheet: null };
      const attempts = new Map(now.attempts).set(action.item.id, attempt);
      // A page out of date draws no row: the save's answer decides what it shows.
      const shown: SaveState = now.stale
        ? { ...now, attempts }
        : { ...now, attempts, added: [action.item, ...now.added.filter((item) => item.id !== action.item.id)], ...say(now, action.item.id, "Saving…") };
      // The sheet that sent it closes and keeps nothing; a draft waiting its turn opens.
      if (!shown.open || shown.key !== action.key) return shown;
      const closed: SaveState = { ...shown, open: false, error: null, back: false, draft: EMPTY_DRAFT };
      return reopenWaiting(closed) ?? closed;
    }
    case "saved": {
      const attempt = now.attempts.get(action.id);
      // Not on its way: an answer for an account that has left, or a second answer.
      if (!attempt || attempt.error !== null) return now;
      const attempts = without(now.attempts, [action.id]);
      // Drawn as the server stored it, which may differ from the switch when the setting changed elsewhere.
      const quiet = action.skipAi ?? attempt.quiet;
      if (attempt.sheet) {
        // The sheet that waited for it closes and keeps nothing, and the next
        // that waits opens. Closed meanwhile, it keeps nothing of it either.
        const shown = now.open && now.key === attempt.sheet.key;
        const closed: SaveState = shown
          ? { ...now, attempts, open: false, error: null, back: false, draft: EMPTY_DRAFT }
          : { ...now, attempts, draft: !now.open && now.draft.id === action.id ? EMPTY_DRAFT : now.draft };
        // Its row shows at the top, saved. A page out of date draws none.
        const row: ListItem = { ...attempt.sheet.item, status: quiet ? "ready" : "pending", notAnalyzed: quiet };
        const added: SaveState = now.stale
          ? closed
          : { ...closed, added: [row, ...closed.added.filter((item) => item.id !== action.id)], ...savedNews(closed, action.id, shown) };
        return shown ? showWaiting(added) : added;
      }
      if (now.stale) return { ...now, attempts };
      return {
        ...now,
        attempts,
        added: now.added.map((item) => (item.id === action.id ? { ...item, status: quiet ? "ready" : "pending", notAnalyzed: quiet } : item)),
        ...savedNews(now, action.id),
      };
    }
    case "fail": {
      const attempt = now.attempts.get(action.id);
      if (!attempt || attempt.error !== null) return now;
      const out: SaveState = { ...now, added: now.added.filter((item) => item.id !== action.id), attempts: without(now.attempts, [action.id]) };
      if (attempt.sheet) return failInSheet(out, attempt.draft, attempt.sheet.key, action.error);
      // Copy first: its row goes, and it comes back in the sheet before the others.
      if (now.stale || action.error === "account_changed") return goStale(bringBack(out, [attempt.draft], "account_changed"));
      if (action.error === "signed_out" || attempt.joins) return signedOut(out, [attempt.draft]);
      return {
        ...now,
        attempts: new Map(now.attempts).set(action.id, { ...attempt, error: action.error }),
        added: now.added.map((item) => (item.id === action.id ? { ...item, status: "not_saved" } : item)),
        ...say(now, action.id, action.announce, "failed"),
      };
    }
    case "retry": {
      const attempt = now.attempts.get(action.id);
      // Only a row that isn't saved, on a page that is not out of date.
      if (now.stale || !attempt || attempt.error === null) return now;
      return {
        ...now,
        attempts: new Map(now.attempts).set(action.id, { ...attempt, error: null }),
        added: now.added.map((item) => (item.id === action.id ? { ...item, status: "saving" } : item)),
        ...say(now, action.id, "Saving…"),
      };
    }
    case "discard": {
      const attempt = now.attempts.get(action.id);
      if (!attempt || attempt.error === null) return now;
      return {
        ...now,
        attempts: without(now.attempts, [action.id]),
        added: now.added.filter((item) => item.id !== action.id),
        ...say(now, action.id, "Discarded."),
      };
    }
    case "account_changed":
      return goStale(now);
  }
}

/**
 * Whether the sheet shown is the last that copy first brings back: nothing
 * waits after it, and no save still on its way can come back after it. Only
 * then does it offer the step that loses the page, "Reload" or "Sign in
 * again", so that step never drops a draft that hasn't been shown.
 */
export function isLastSheet(state: SaveState): boolean {
  if (state.waiting.length > 0) return false;
  for (const attempt of state.attempts.values()) if (attempt.error === null && (state.stale || attempt.joins)) return false;
  return true;
}

/**
 * Whether something added in this visit could still be lost unseen: a save
 * on its way, a row that isn't saved, or a draft that came back to copy
 * first and waits its turn, or is in the sheet, which only home shows.
 * While one is, a "Reload" that another page offers because another account
 * has signed in opens home instead, where each comes back in the sheet
 * first (USE-172).
 */
export function holdsUnsaved(state: SaveState): boolean {
  return state.attempts.size > 0 || state.waiting.length > 0 || (state.open && state.back);
}

/** The owner's "Don't analyze new items" for the sheet: null when it is not known for the account the page holds. */
export function skipAiSetting(state: SaveState): boolean | null {
  if (!state.setting || (state.owner !== null && state.setting.owner !== state.owner)) return null;
  return state.setting.skipAiByDefault;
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
