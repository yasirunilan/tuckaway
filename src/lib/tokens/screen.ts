import { isPlainLabel, LABEL_MAX_LENGTH } from "./label";
import type { TokenSummary } from "./types";

// The capture-token section of the settings page as a value: the list, and
// the one sheet with its steps (create, the token shown once, leave without
// copying, revoke). The rules are here so that each state can be rendered and
// tested without a browser; the page only holds the value. The wording is in
// docs/DESIGN.md, "Settings and capture tokens".

/** The most live tokens an account may have. The database enforces it; the page only says so. */
export const MAX_ACTIVE_TOKENS = 10;

export type LabelProblem = "empty" | "too_long" | "invalid";
/**
 * `review_account`: the shared review account, which can't have tokens (USE-110).
 * `session_busy`: Tuckaway is busy (USE-226). Nothing was done.
 */
export type CreateError = LabelProblem | "too_many" | "review_account" | "session_busy" | "failed" | "signed_out";
export type RevokeError = "session_busy" | "failed" | "signed_out";
export type LoadError = "session_busy" | "failed" | "signed_out";
export type CopyResult = "none" | "copied" | "failed";

export type Sheet =
  | { step: "closed" }
  | { step: "create"; label: string; error: CreateError | null; busy: boolean }
  /**
   * `token` is the plain token, held here and nowhere else, and only until
   * the sheet closes. The sheet draws it on for its slide out, and then lets
   * it go (USE-332). `copy` is the result of the latest press of "Copy
   * token", `copied` whether any press has worked, and `presses` counts them
   * so that the same result is read out again on the next press.
   */
  | { step: "reveal"; id: string; token: string; copy: CopyResult; copied: boolean; presses: number }
  | { step: "leave"; id: string; token: string; copy: CopyResult; copied: boolean; presses: number }
  | { step: "revoke"; id: string; error: RevokeError | null; busy: boolean };

/** Where focus goes after a change. `seq` makes the same target a new request. */
export type Focus = {
  target: "label" | "heading" | "copy" | "cancel" | "create" | "row" | "revoke";
  id?: string;
  seq: number;
};

export type TokenScreenState = {
  /** Null while the list could not be read. */
  tokens: TokenSummary[] | null;
  /** Why the list is not shown, and whether "Try again" is on its way. */
  load: { error: LoadError | null; busy: boolean };
  sheet: Sheet;
  /** Read out politely from a region on the page. Never a label or a token. */
  announcement: string;
  focus: Focus | null;
  /**
   * The create request the open sheet is waiting for, by the number the page
   * gave it, or null. A reply for any other request (one sent from a sheet
   * that has since been given up) never changes the sheet that is open now.
   */
  pending: number | null;
};

export function initialTokenScreen(tokens: TokenSummary[] | null): TokenScreenState {
  return { tokens, load: { error: tokens ? null : "failed", busy: false }, sheet: { step: "closed" }, announcement: "", focus: null, pending: null };
}

export type TokenScreenAction =
  | { type: "open_create" }
  | { type: "label"; label: string }
  /** `request` is a number the page gives each create request, never reused in one visit. */
  | { type: "create_start"; request: number }
  /** `request` is left out for a label the page refused itself, before sending anything. */
  | { type: "create_failed"; error: CreateError; request?: number }
  | { type: "created"; request: number; id: string; token: string; label: string; createdAt: string }
  | { type: "copied"; ok: boolean }
  /** "Done" or the close button on the token step. */
  | { type: "done" }
  | { type: "back_to_token" }
  | { type: "leave" }
  /** The close button, Escape or the scrim, on a step that may be closed that way. */
  | { type: "close" }
  | { type: "open_revoke"; id: string }
  | { type: "revoke_start" }
  | { type: "revoke_failed"; error: RevokeError }
  | { type: "revoked"; id: string; at: string }
  /** The token is not there for this account any more. */
  | { type: "revoke_gone"; id: string }
  | { type: "reload_start" }
  | { type: "reloaded"; tokens: TokenSummary[] }
  | { type: "reload_failed"; error: LoadError }
  /**
   * The page is no longer on screen: Next.js keeps a page the person has
   * left, hidden, and can show it again on Back, Forward or a link. Whatever
   * step the sheet is on is given up, and a token on it is dropped.
   */
  | { type: "hidden" };

/** Why a label cannot be sent, checked as the server will check it, or null. */
export function labelProblem(label: string): LabelProblem | null {
  const trimmed = label.trim();
  if (trimmed.length === 0) return "empty";
  if (Array.from(trimmed).length > LABEL_MAX_LENGTH) return "too_long";
  return isPlainLabel(trimmed) ? null : "invalid";
}

export const isLabelProblem = (error: CreateError | null): error is LabelProblem => error === "empty" || error === "too_long" || error === "invalid";

/** Live tokens first, newest created at the top; then revoked ones, most recently revoked at the top. */
export function orderTokens(tokens: readonly TokenSummary[]): TokenSummary[] {
  const time = (value: string | null) => (value ? Date.parse(value) || 0 : 0);
  const live = tokens.filter((token) => token.revokedAt === null).sort((a, b) => time(b.createdAt) - time(a.createdAt));
  const revoked = tokens.filter((token) => token.revokedAt !== null).sort((a, b) => time(b.revokedAt) - time(a.revokedAt));
  return [...live, ...revoked];
}

export function activeCount(tokens: readonly TokenSummary[] | null): number {
  return tokens ? tokens.filter((token) => token.revokedAt === null).length : 0;
}

/** True when no token can be created: the button gives way to the line that says why. */
export function atLimit(tokens: readonly TokenSummary[] | null): boolean {
  return activeCount(tokens) >= MAX_ACTIVE_TOKENS;
}

/**
 * The same words twice in a row would not be read out the second time,
 * because nothing changed. A trailing no-break space makes the second one a
 * change that cannot be seen or heard.
 */
function again(now: string, text: string): string {
  return now === text ? `${text} ` : text;
}

function focus(now: TokenScreenState, target: Focus["target"], id?: string): Focus {
  return { target, id, seq: (now.focus?.seq ?? 0) + 1 };
}

/** Back to the page after the sheet: "Create a token", or the line that has taken its place. */
function closed(now: TokenScreenState, tokens = now.tokens): TokenScreenState {
  return { ...now, tokens, sheet: { step: "closed" }, focus: focus(now, "create") };
}

export function tokenScreenReducer(now: TokenScreenState, action: TokenScreenAction): TokenScreenState {
  const sheet = now.sheet;
  switch (action.type) {
    case "open_create":
      if (sheet.step !== "closed" || atLimit(now.tokens)) return now;
      return { ...now, sheet: { step: "create", label: "", error: null, busy: false }, focus: focus(now, "label"), pending: null };
    case "label":
      // While it is being sent, what is in the field is what is being sent.
      if (sheet.step !== "create" || sheet.busy) return now;
      return { ...now, sheet: { ...sheet, label: action.label } };
    case "create_start":
      if (sheet.step !== "create" || sheet.busy) return now;
      return { ...now, sheet: { ...sheet, busy: true, error: null }, pending: action.request };
    case "create_failed":
      if (sheet.step !== "create") return now;
      // The reply to an earlier sheet's request: this sheet is not waiting for it.
      if (action.request !== undefined && action.request !== now.pending) return now;
      // A label error puts focus back in the field; the others leave it on the button.
      return { ...now, sheet: { ...sheet, busy: false, error: action.error }, focus: isLabelProblem(action.error) ? focus(now, "label") : now.focus, pending: null };
    case "created": {
      const row: TokenSummary = { id: action.id, label: action.label, createdAt: action.createdAt, lastUsedAt: null, revokedAt: null };
      // A list that could not be read stays unread: one row would pass for the whole list.
      const tokens = now.tokens ? [row, ...now.tokens.filter((token) => token.id !== action.id)] : null;
      // Shown only by the sheet that sent this very request and is still
      // waiting for it. Otherwise that sheet was given up (the page was left),
      // perhaps for a new one: the token exists, so its row is listed, but it
      // is never shown, and the sheet open now is left as it is.
      if (sheet.step !== "create" || !sheet.busy || now.pending !== action.request) return { ...now, tokens };
      return { ...now, tokens, sheet: { step: "reveal", id: action.id, token: action.token, copy: "none", copied: false, presses: 0 }, focus: focus(now, "heading"), pending: null };
    }
    case "copied":
      if (sheet.step !== "reveal") return now;
      return { ...now, sheet: { ...sheet, copy: action.ok ? "copied" : "failed", copied: sheet.copied || action.ok, presses: sheet.presses + 1 } };
    case "done":
      if (sheet.step !== "reveal") return now;
      // Once a copy has worked, the person may leave without being asked.
      if (sheet.copied) return closed(now);
      return { ...now, sheet: { ...sheet, step: "leave" }, focus: focus(now, "heading") };
    case "back_to_token":
      if (sheet.step !== "leave") return now;
      return { ...now, sheet: { ...sheet, step: "reveal" }, focus: focus(now, "copy") };
    case "leave":
      return sheet.step === "leave" ? closed(now) : now;
    case "close":
      if (sheet.step === "create" && !sheet.busy) return closed(now);
      if (sheet.step === "revoke" && !sheet.busy) return { ...now, sheet: { step: "closed" }, focus: focus(now, "revoke", sheet.id) };
      // The token step, the leave step and a sheet at work are not closed this way.
      return now;
    case "open_revoke": {
      const token = now.tokens?.find((found) => found.id === action.id);
      if (sheet.step !== "closed" || !token || token.revokedAt !== null) return now;
      return { ...now, sheet: { step: "revoke", id: action.id, error: null, busy: false }, focus: focus(now, "cancel") };
    }
    case "revoke_start":
      if (sheet.step !== "revoke" || sheet.busy) return now;
      return { ...now, sheet: { ...sheet, busy: true, error: null } };
    case "revoke_failed":
      if (sheet.step !== "revoke") return now;
      return { ...now, sheet: { ...sheet, busy: false, error: action.error } };
    case "revoked": {
      const tokens = now.tokens?.map((token) => (token.id === action.id && token.revokedAt === null ? { ...token, revokedAt: action.at } : token)) ?? null;
      // The sheet was given up while revoking (the page was left): the row still shows what happened.
      if (sheet.step !== "revoke" || sheet.id !== action.id) return { ...now, tokens };
      // The row's "Revoke" is gone, so focus goes to the row itself.
      return { ...now, tokens, sheet: { step: "closed" }, announcement: again(now.announcement, "Token revoked."), focus: focus(now, "row", action.id) };
    }
    case "revoke_gone": {
      const tokens = now.tokens?.filter((token) => token.id !== action.id) ?? null;
      if (sheet.step !== "revoke" || sheet.id !== action.id) return { ...now, tokens };
      return closed(now, tokens);
    }
    case "hidden":
      // Focus is not moved: nothing on a hidden page can take it.
      return sheet.step === "closed" && now.pending === null ? now : { ...now, sheet: { step: "closed" }, pending: null };
    case "reload_start":
      return now.load.busy ? now : { ...now, load: { ...now.load, busy: true } };
    case "reloaded":
      return { ...now, tokens: action.tokens, load: { error: null, busy: false } };
    case "reload_failed":
      return { ...now, load: { error: action.error, busy: false } };
  }
}
