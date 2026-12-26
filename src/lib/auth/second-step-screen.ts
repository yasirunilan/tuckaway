import { SETUP_FRESH_MS, type SecondStepStatus } from "./second-step-state";

// The settings page's "Sign-in" section and its one sheet (USE-49), as a
// value: whether the authenticator app is on, the done line, and the sheet's
// views. 2a "Turn on the authenticator app?", 2b the setup key, 2c the first
// code, 2d "Setup took too long" or "Setup ended", and the turn-off sheet.
// The rules are here so that each state can be drawn and tested without a
// browser; the page holds the value and makes the calls. The wording is in
// docs/DESIGN.md, "Authenticator app second step (USE-49)".
//
// A setup's key and its QR code are held here and nowhere else, and only
// while the setup lasts: closing the sheet, leaving the page and an account
// change all drop them. The QR code is held only as a `blob:` address in this
// page, which the page revokes once it leaves the value.

export type CopyResult = "none" | "copied" | "failed";

/** One setup, as the sheet shows it. */
export type Setup = {
  factorId: string;
  /** The setup key, base32, without spaces. Shown once, as text. */
  key: string;
  /** The QR code, only ever a `blob:` address made in this page. */
  qrUrl: string;
  /** The sign-in service's `otpauth://` address, for the one-tap link on phones; null when there is none. */
  link: string | null;
  /** An unfinished setup was removed to make this one. */
  replacedUnfinished: boolean;
};

export type Section =
  | { kind: "on"; since: string | null }
  | { kind: "off" }
  /** Could not be read. Never drawn as off. */
  /** `sessionBusy`: the read was answered busy (USE-226). */
  | { kind: "unknown"; busy: boolean; signedOut: boolean; sessionBusy?: true };

export type DoneLine = "turned_on" | "turned_off" | "cancelled";

/** Why there is no setup key on 2b: no usable answer, a failure on the server, or the session is gone. */
/** `review_account`: the shared review account, which can't have one (USE-110). */
/** `session_busy`: Tuckaway is busy (USE-226), so no setup was started. */
export type KeyProblem = "offline" | "server_error" | "session_busy" | "signed_out" | "review_account";
/** What the code field says: not 6 digits, a wrong code, or busy (a notice, not an error). */
export type CodeField = "format" | "wrong" | "busy";
/**
 * What the sheet's error area says: a failure on the server, with nothing
 * changed; no usable answer and still as it was; no usable answer and not
 * known; the session is gone; and, turning off only, a failure after the
 * other sessions were signed out, or may have been (decision 96).
 */
export type CodeProblem = "server_error" | "offline" | "unknown" | "signed_out" | "failed_after_signout";

/** What turning off answered, short of no usable answer and a change of account, which the page handles itself. */
export type TurnOffAnswer = "wrong" | "busy" | "already_off" | "signed_out" | "failed" | "failed_after_signout";

/**
 * What the turn-off sheet shows for an answer. "failed" says nothing changed;
 * "failed_after_signout" must not: the other devices were signed out, or may
 * have been, while the authenticator app is still on.
 */
export function turnOffAnswer(answer: TurnOffAnswer): SecondStepAction {
  switch (answer) {
    case "wrong":
    case "busy":
      return { type: "check_failed", field: answer };
    case "already_off":
      return { type: "already", on: false };
    case "signed_out":
    case "failed_after_signout":
      return { type: "check_failed", problem: answer };
    case "failed":
      return { type: "check_failed", problem: "server_error" };
  }
}

type CodeEntry = { code: string; field: CodeField | null; problem: CodeProblem | null; busy: boolean; wrongs: number };

export type Sheet =
  | { step: "closed" }
  /** 2a. `old`: this session's email sign-in is too old for a setup, so it asks for a new one first. */
  | { step: "confirm"; old: boolean }
  /** 2b. `setup` is null while the key is being made, or when it could not be. */
  | { step: "key"; setup: Setup | null; problem: KeyProblem | null; copy: CopyResult; presses: number }
  /** 2c. */
  | ({ step: "code"; setup: Setup } & CodeEntry)
  /** 2d. */
  | { step: "ended"; reason: "too_late" | "setup_gone" }
  /** The turn-off sheet. */
  | ({ step: "off" } & CodeEntry);

/** Where focus goes after a change. `seq` makes the same target a new request. */
export type Focus = {
  target: "opener" | "cancel" | "sign_in_again" | "heading" | "field" | "primary" | "done" | "tokens";
  seq: number;
};

export type SecondStepScreen = {
  section: Section;
  done: DoneLine | null;
  sheet: Sheet;
  /**
   * Read out politely from the page's status region once the sheet has
   * closed: a done line, or "already on/off". The sheet's own region says
   * `sheetAnnouncement`. Never a key, a code or an address.
   */
  announcement: string;
  focus: Focus | null;
  /**
   * The setup-key request the open sheet waits for, by the number the page
   * gave it, or null. A reply for any other request (one sent from a sheet
   * that has since closed) never changes the sheet that is open now.
   */
  pending: number | null;
};

export type SecondStepAction =
  /** "Turn on". `old`: the browser found this session's email sign-in too old, or could not tell. */
  | { type: "open_on"; old: boolean }
  /** "Turn off". */
  | { type: "open_off" }
  /** "Cancel", "Close", the close button, Escape or the scrim, where they close the sheet without giving a setup up. */
  | { type: "close" }
  /** The close button on 2b or 2c: the setup is given up. */
  | { type: "give_up" }
  /** "See your capture tokens" on 2a. */
  | { type: "see_tokens" }
  /** "Continue", "Try again" or "Start again": a new setup key is asked for. */
  | { type: "key_start"; request: number }
  | { type: "key_ready"; request: number; setup: Setup }
  | { type: "key_failed"; request: number; problem: KeyProblem }
  /** The server found this sign-in too old for a setup: back to 2a with the sign-in paragraph. */
  | { type: "too_old"; request?: number }
  | { type: "copied"; ok: boolean }
  /** "Next" on 2b. */
  | { type: "next" }
  /** "Back" on 2c. */
  | { type: "back" }
  | { type: "code"; code: string }
  /** "Turn on" on 2c, or "Turn off": the code is being checked. */
  | { type: "check_start" }
  | { type: "check_failed"; field?: CodeField; problem?: CodeProblem }
  | { type: "turned_on"; since: string }
  | { type: "turned_off" }
  /** The authenticator app was found already on, or already off: the sheet closes and the section says so. */
  | { type: "already"; on: boolean; since?: string | null }
  /** The setup cannot be finished: too late, or replaced or cancelled elsewhere. */
  | { type: "setup_over"; reason: "too_late" | "setup_gone" }
  /** "Try again" on a section that could not be read. */
  | { type: "reload_start" }
  /** What the section's "Try again" found: the state, or why not. */
  | { type: "reloaded"; status: SecondStepStatus }
  | { type: "reload_failed"; signedOut: boolean; sessionBusy?: true }
  /**
   * The page is no longer on screen: Next.js keeps a page the person has
   * left, hidden, and can show it again. Whatever the sheet held is given up,
   * the key and the QR code with it. Switching to the authenticator app and
   * back is not this: the page stays on screen in its own tab.
   */
  | { type: "hidden" };

export function sectionFrom(status: SecondStepStatus | null): Section {
  if (status === null) return { kind: "unknown", busy: false, signedOut: false };
  return status.on ? { kind: "on", since: status.since } : { kind: "off" };
}

export function initialSecondStepScreen(status: SecondStepStatus | null): SecondStepScreen {
  return { section: sectionFrom(status), done: null, sheet: { step: "closed" }, announcement: "", focus: null, pending: null };
}

/**
 * Whether a sign-in at `signedInAt` is too old to start a setup, as the
 * browser sees it from the time the page was drawn with. A time that is not
 * known counts as old. The server checks again, and the database's 15
 * minutes are the final rule.
 */
export function signInTooOld(signedInAt: number | null, now: number): boolean {
  return signedInAt === null || now - signedInAt > SETUP_FRESH_MS;
}

/** The setup the sheet holds, if any: its key and QR code are on screen or one step away. */
export function setupOf(sheet: Sheet): Setup | null {
  return sheet.step === "key" || sheet.step === "code" ? sheet.setup : null;
}

/** Whether the close button, Escape and the scrim may close the sheet on this view without giving a setup up. */
export function closable(sheet: Sheet): boolean {
  if (sheet.step === "confirm" || sheet.step === "ended") return true;
  return sheet.step === "off" && !sheet.busy;
}

/** Whether the close button gives a setup up here: 2b at any moment, 2c while no code is being checked. */
export function givesUp(sheet: Sheet): boolean {
  return sheet.step === "key" || (sheet.step === "code" && !sheet.busy);
}

/**
 * The heading each section fragment names. Only these are ever acted on
 * (architect's plan, section 10). `#new-items` and `#capture-tokens` come
 * from the guide's links (USE-107).
 */
const SECTION_FRAGMENTS: Readonly<Record<string, string>> = { "#sign-in": "sign-in-heading", "#new-items": "new-items-heading", "#capture-tokens": "tokens-heading" };

/** The id of the heading `hash` names, or null. The fragment's text is never used for anything else. */
export function sectionForFragment(hash: string): string | null {
  return Object.hasOwn(SECTION_FRAGMENTS, hash) ? SECTION_FRAGMENTS[hash] : null;
}

const NO_CODE: CodeEntry = { code: "", field: null, problem: null, busy: false, wrongs: 0 };

export const ANNOUNCEMENTS = {
  gettingKey: "Getting your setup key…",
  copied: "Copied. Paste it into your authenticator app.",
  alreadyOn: "The authenticator app is already on.",
  alreadyOff: "The authenticator app is already off.",
  turned_on: "Turned on. Your other devices are signed out. Each one needs both codes to get back in.",
  turned_off: "Turned off. Your other devices are signed out. Each one needs only a new code from your email to get back in. You can delete the Tuckaway entry from your authenticator app.",
  cancelled: "Setup cancelled. Nothing changed. If you added Tuckaway to your authenticator app, delete that entry. Its codes won't work.",
} as const;

/**
 * The same words twice in a row would not be read out the second time,
 * because nothing changed. A trailing no-break space makes the second one a
 * change that cannot be seen or heard.
 */
function again(now: string, text: string): string {
  return now === text ? `${text} ` : text;
}

function focus(now: SecondStepScreen, target: Focus["target"]): Focus {
  return { target, seq: (now.focus?.seq ?? 0) + 1 };
}

/** A setup's QR code is accepted only as a `blob:` address. */
function acceptable(setup: Setup): boolean {
  return setup.qrUrl.startsWith("blob:");
}

/**
 * What the sheet's own status region says, from the sheet as it is:
 * "Getting your setup key…" only while a key is on its way, and "Copied.
 * Paste it into your authenticator app." only while the key view shows after
 * a copy that worked. Empty on every other view, so every change of view
 * empties it, and nothing from the sheet is left for a screen reader to find
 * or for the page's region to read out once the sheet closes.
 */
export function sheetAnnouncement(screen: SecondStepScreen): string {
  const sheet = screen.sheet;
  if (sheet.step !== "key") return "";
  if (sheet.setup === null) return screen.pending !== null && sheet.problem === null ? ANNOUNCEMENTS.gettingKey : "";
  // Each press says it again: every second one ends in a no-break space, which is not seen or heard.
  return sheet.copy === "copied" ? `${ANNOUNCEMENTS.copied}${sheet.presses % 2 === 0 ? " " : ""}` : "";
}

/** The section and its sheet after an action. `announcement` is the page's region: done lines and "already on/off" only. */
export function secondStepReducer(now: SecondStepScreen, action: SecondStepAction): SecondStepScreen {
  const sheet = now.sheet;
  switch (action.type) {
    case "open_on":
      if (sheet.step !== "closed" || now.section.kind !== "off") return now;
      // The done line goes once "Turn on" is pressed again. Focus starts on
      // "Cancel", as in every confirmation that states consequences.
      return { ...now, done: null, sheet: { step: "confirm", old: action.old }, announcement: "", focus: focus(now, "cancel"), pending: null };
    case "open_off":
      if (sheet.step !== "closed" || now.section.kind !== "on") return now;
      return { ...now, done: null, sheet: { step: "off", ...NO_CODE }, announcement: "", focus: focus(now, "field"), pending: null };
    case "close":
      if (sheet.step === "closed" || !closable(sheet)) return now;
      return { ...now, sheet: { step: "closed" }, focus: focus(now, "opener"), pending: null };
    case "give_up": {
      if (!givesUp(sheet)) return now;
      // No done line when no key was shown: nothing was made.
      const shown = setupOf(sheet) !== null;
      return {
        ...now,
        sheet: { step: "closed" },
        done: shown ? "cancelled" : null,
        announcement: shown ? again(now.announcement, ANNOUNCEMENTS.cancelled) : now.announcement,
        focus: focus(now, "opener"),
        pending: null,
      };
    }
    case "see_tokens":
      if (sheet.step !== "confirm") return now;
      return { ...now, sheet: { step: "closed" }, focus: focus(now, "tokens") };
    case "key_start":
      // From 2a's "Continue", 2b's "Try again", or 2d's "Start again".
      if (sheet.step === "confirm" ? sheet.old : sheet.step === "key" ? sheet.setup !== null : !(sheet.step === "ended" && sheet.reason === "setup_gone")) return now;
      return { ...now, sheet: { step: "key", setup: null, problem: null, copy: "none", presses: 0 }, focus: focus(now, "heading"), pending: action.request };
    case "key_ready":
      if (sheet.step !== "key" || sheet.setup !== null || now.pending !== action.request || !acceptable(action.setup)) return now;
      // Focus stays on the heading, where it went when this view appeared.
      return { ...now, sheet: { ...sheet, setup: action.setup, problem: null }, pending: null };
    case "key_failed":
      if (sheet.step !== "key" || sheet.setup !== null || now.pending !== action.request) return now;
      return { ...now, sheet: { ...sheet, problem: action.problem }, pending: null };
    case "too_old":
      if (action.request !== undefined ? sheet.step !== "key" || now.pending !== action.request : sheet.step === "closed") return now;
      return { ...now, sheet: { step: "confirm", old: true }, focus: focus(now, "sign_in_again"), pending: null };
    case "copied":
      if (sheet.step !== "key" || !sheet.setup) return now;
      return { ...now, sheet: { ...sheet, copy: action.ok ? "copied" : "failed", presses: sheet.presses + 1 } };
    case "next":
      if (sheet.step !== "key" || !sheet.setup) return now;
      return { ...now, sheet: { step: "code", setup: sheet.setup, ...NO_CODE }, focus: focus(now, "field") };
    case "back":
      // The same key; the code typed is dropped.
      if (sheet.step !== "code" || sheet.busy) return now;
      return { ...now, sheet: { step: "key", setup: sheet.setup, problem: null, copy: "none", presses: 0 }, focus: focus(now, "heading") };
    case "code":
      if ((sheet.step !== "code" && sheet.step !== "off") || sheet.busy) return now;
      return { ...now, sheet: { ...sheet, code: action.code } };
    case "check_start":
      if ((sheet.step !== "code" && sheet.step !== "off") || sheet.busy) return now;
      return { ...now, sheet: { ...sheet, busy: true, field: null, problem: null } };
    case "check_failed": {
      if (sheet.step !== "code" && sheet.step !== "off") return now;
      const field = action.field ?? null;
      const wrongs = sheet.wrongs + (field === "wrong" ? 1 : 0);
      // A verdict on what was typed puts focus in the field; busy and failures leave it on the button.
      const target = field === "format" || field === "wrong" ? "field" : "primary";
      return { ...now, sheet: { ...sheet, busy: false, field, problem: action.problem ?? null, wrongs }, focus: focus(now, target) };
    }
    case "turned_on":
      if (sheet.step !== "code") return now;
      return {
        ...now,
        section: { kind: "on", since: action.since },
        done: "turned_on",
        sheet: { step: "closed" },
        announcement: again(now.announcement, ANNOUNCEMENTS.turned_on),
        focus: focus(now, "done"),
        pending: null,
      };
    case "turned_off":
      if (sheet.step !== "off") return now;
      return {
        ...now,
        section: { kind: "off" },
        done: "turned_off",
        sheet: { step: "closed" },
        announcement: again(now.announcement, ANNOUNCEMENTS.turned_off),
        focus: focus(now, "done"),
        pending: null,
      };
    case "already":
      return {
        ...now,
        section: action.on ? { kind: "on", since: action.since ?? (now.section.kind === "on" ? now.section.since : null) } : { kind: "off" },
        done: null,
        sheet: { step: "closed" },
        announcement: again(now.announcement, action.on ? ANNOUNCEMENTS.alreadyOn : ANNOUNCEMENTS.alreadyOff),
        focus: sheet.step === "closed" ? now.focus : focus(now, "opener"),
        pending: null,
      };
    case "setup_over":
      if (sheet.step !== "code" && sheet.step !== "key") return now;
      return { ...now, sheet: { step: "ended", reason: action.reason }, focus: focus(now, "heading"), pending: null };
    case "reload_start":
      if (now.section.kind !== "unknown" || now.section.busy) return now;
      return { ...now, section: { ...now.section, busy: true } };
    case "reloaded":
      return { ...now, section: sectionFrom(action.status) };
    case "reload_failed":
      if (now.section.kind !== "unknown") return now;
      return { ...now, section: { kind: "unknown", busy: false, signedOut: action.signedOut, ...(action.sessionBusy ? { sessionBusy: true } : {}) } };
    case "hidden":
      // Focus is not moved: nothing on a hidden page can take it.
      return sheet.step === "closed" && now.pending === null ? now : { ...now, sheet: { step: "closed" }, pending: null };
  }
}
