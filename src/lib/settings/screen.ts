// The "What's sent to an AI provider" section of the settings page as one
// value, changed by one pure function. The wording is in docs/DESIGN.md,
// "Don't analyze by default".
//
// The rule that matters: the switch never shows a state the server does not
// hold. While a change is on its way the switch shows where it was moved to,
// and the row says "Saving…"; when the server refuses or does not answer, the
// switch goes back and the message says which way the setting still is.

/** `session_busy`: Tuckaway is busy (USE-226), so nothing was read or changed. */
export type SettingError = "session_busy" | "failed" | "signed_out";

export type SkipAiSection = {
  /** What the server holds, or null when it could not be read. */
  held: boolean | null;
  /** Where the switch was moved to while the change is on its way; null when none is. */
  pending: boolean | null;
  /** Why the last change failed. Cleared by the next press. */
  error: SettingError | null;
  load: { busy: boolean; error: SettingError | null };
  /** Read out politely when it changes. */
  announcement: string;
};

export type SkipAiAction =
  | { type: "change_start"; value: boolean }
  | { type: "changed"; value: boolean }
  | { type: "change_failed"; error: SettingError }
  | { type: "load_start" }
  | { type: "loaded"; value: boolean }
  | { type: "load_failed"; error: SettingError };

export function initialSkipAiSection(held: boolean | null): SkipAiSection {
  return { held, pending: null, error: null, load: { busy: false, error: held === null ? "failed" : null }, announcement: "" };
}

/** The same words twice in a row would not be read out again; a trailing no-break space makes them a change. */
function announce(now: string, text: string): string {
  return now === text ? `${text} ` : text;
}

export function skipAiReducer(now: SkipAiSection, action: SkipAiAction): SkipAiSection {
  switch (action.type) {
    case "change_start":
      // Nothing to change from while the value is unknown, and one change at a time.
      if (now.held === null || now.pending !== null || action.value === now.held) return now;
      return { ...now, pending: action.value, error: null };
    case "changed":
      return { ...now, held: action.value, pending: null, error: null, announcement: announce(now.announcement, "Setting saved.") };
    case "change_failed":
      return now.pending === null ? now : { ...now, pending: null, error: action.error };
    case "load_start":
      return now.load.busy ? now : { ...now, load: { busy: true, error: null } };
    case "loaded":
      return { ...now, held: action.value, pending: null, error: null, load: { busy: false, error: null } };
    case "load_failed":
      return { ...now, load: { busy: false, error: action.error } };
  }
}

/** Where the switch is drawn: where it was moved to while saving, otherwise what the server holds. */
export function shownSkipAi(section: SkipAiSection): boolean | null {
  return section.pending ?? section.held;
}

/** The message for a failed change. It says which way the setting still is, so nobody believes their saves are private when they are not. */
export function changeFailedMessage(held: boolean): string {
  return `Couldn't change this setting. It is still ${held ? "on" : "off"}. Check your connection and try again.`;
}
