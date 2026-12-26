// Every word that says Tuckaway is busy (USE-162), word for word from
// docs/DESIGN.md, "Tuckaway is busy (USE-162)", "Words for the owner's
// approval": B1 to B14 with choice W1. The screens and the busy page the
// proxy draws read them from here, so they cannot drift apart.
//
// None of them says the person is signed in or signed out, asks them to sign
// in, or names a cause: the same words fit a used-up refresh allowance
// (threat 253) and an outage (threat 124).

/** B1: the busy page's tab title. */
export const BUSY_TAB_TITLE = "Busy · Tuckaway";
/** B2: the busy page's and search's heading. Search also announces it. */
export const BUSY_HEADING = "Tuckaway is busy";
/** B3: the busy page's and search's paragraph. */
export const BUSY_PARAGRAPH = "Wait a minute, then try again.";
/** B4: the busy page's status at a share address. */
export const BUSY_SHARE_STATUS = "Not saved yet";
/** B5: the busy page's paragraph at a share address, in place of B3. */
export const BUSY_SHARE_PARAGRAPH = "What was shared is kept on this device for up to 10 minutes. Wait a minute, then try again.";
/** B6: home's line after "Couldn't load more.". */
export const BUSY_MORE_TEXT = "Tuckaway is busy right now. Wait a minute, then try again.";
/** B7 and B8: the add sheet's line after "Couldn't save.", below 768px ("screen") and from 768px ("tab"). */
export const BUSY_SHEET_TEXT = {
  screen: "Tuckaway is busy right now. What you added stays here while this screen is open. Wait a minute, then choose “Save” again.",
  tab: "Tuckaway is busy right now. What you added stays here while this tab is open. Wait a minute, then choose “Save” again.",
} as const;
/** B9: the share page's paragraph while it waits. */
export const BUSY_SHARE_WAITING_TEXT = "Tuckaway is busy right now. Keep this screen open: it tries again by itself every minute.";
/** B10: the share page's status, announced once when it starts to wait. */
export const BUSY_SHARE_WAITING_STATUS = "Tuckaway is busy. Waiting a minute, then saving.";
/** B11: the import's note under its counts while it waits. */
export const BUSY_IMPORT_TEXT = "Tuckaway is busy right now. The import tries again by itself every minute.";
/** B12: the import's status, announced once. */
export const BUSY_IMPORT_STATUS = "Import waiting: Tuckaway is busy.";
/** B13: the export's note under its counts while it builds and waits. */
export const BUSY_EXPORT_TEXT = "Tuckaway is busy right now. The export tries again by itself every minute.";
/** B14: the export's status, announced once. */
export const BUSY_EXPORT_STATUS = "Export waiting: Tuckaway is busy.";

// The busy page's two buttons. They are not busy words, and the app uses
// them elsewhere too, but they are kept here so that every word of that page
// comes from this one module, which imports nothing: USE-208's service
// worker can then take them as they are (the plan's addendum, 3).

/** The busy page's button: loads the same address again. */
export const BUSY_TRY_AGAIN = "Try again";
/** The busy page's quiet button: a form post that signs out. */
export const BUSY_SIGN_OUT = "Sign out";
