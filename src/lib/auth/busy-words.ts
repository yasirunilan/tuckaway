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

// Every other place (USE-226), word for word from docs/DESIGN.md, "Tuckaway
// is busy in the other places (USE-226)": B16 to B36, for the owner's
// approval. Each line is that place's own lead, as built, then B6's sentences,
// reused, so the busy sentences cannot drift apart.

const then = (lead: string) => `${lead} ${BUSY_MORE_TEXT}`;

/** B16: Settings, loading the capture tokens. */
export const BUSY_TOKENS_TEXT = then("Couldn't load your tokens.");
/** B17: Settings, the token sheet's "Create". */
export const BUSY_TOKEN_CREATE_TEXT = then("Couldn't create the token.");
/** B18: Settings, revoking a token. */
export const BUSY_TOKEN_REVOKE_TEXT = then("Couldn't revoke the token. It is still active.");
/** B19: Settings, the limits. */
export const BUSY_LIMITS_TEXT = then("Couldn't load your limits.");
/** B20: Settings, loading "Don't analyze new items". */
export const BUSY_SETTING_LOAD_TEXT = then("Couldn't load this setting.");
/** B21: Settings, changing "Don't analyze new items", by the state the switch still has. */
export const BUSY_SETTING_CHANGE_TEXT = {
  on: then("Couldn't change this setting. It is still on."),
  off: then("Couldn't change this setting. It is still off."),
} as const;
/** B22: Settings, reading whether the authenticator app is on. */
export const BUSY_SECOND_STEP_TEXT = then("Couldn't check whether the authenticator app is on.");
/** B23: Settings, getting a setup key. */
export const BUSY_SETUP_KEY_TEXT = then("Couldn't get a setup key. Nothing changed.");
/** B24: Settings, "Sign out everywhere". It stops at "Nothing changed.": busy makes no promise about the session. */
export const BUSY_SIGN_OUT_EVERYWHERE_TEXT = then("Couldn't sign out everywhere. Nothing changed.");
/** B25: the item page's "Check now". */
export const BUSY_CHECK_NOW_TEXT = then("Couldn't check.");
/** B26: the item page's two controls that send to AI: "Try again" on an item that couldn't be read, and "Analyze this". */
export const BUSY_NOT_STARTED_TEXT = then("Not started.");
/** B27: the item page's "Show all". */
export const BUSY_SHOW_ALL_TEXT = then("Couldn't load the rest.");
/** B28: the item page's picture. */
export const BUSY_PICTURE_TEXT = then("Couldn't show this image.");
/** B29: the item page's edit sheet, "Save". */
export const BUSY_EDIT_TEXT = then("Couldn't save your changes.");
/** B30: the item page's "Delete", in the confirmation. */
export const BUSY_DELETE_ITEM_TEXT = then("Couldn't delete this item. It is still saved.");
/** B31: home's Play test invitation, after "No thanks". Nothing to press, so no "Wait a minute". */
export const BUSY_INVITATION_TEXT = "Invitation closed for now, but that couldn't be saved. Tuckaway is busy right now. It may show again next time.";
/** B32: delete account, "Email me a code" and "Send a new code". */
export const BUSY_SEND_CODE_TEXT = then("Couldn't send a code. Nothing was deleted.");
/** B33: delete account, "Delete account" with both codes, in the app code's notice. Neither code was checked. */
export const BUSY_BOTH_CODES_TEXT =
  "Sign-in is busy right now, so your codes weren't checked. Your account wasn't deleted. Wait a few minutes, then enter the same email code and the code your app shows now. If the email code has expired by then, choose “Send a new code”.";
/** B34: the import's "Import". */
export const BUSY_IMPORT_START_TEXT = then("Couldn't start the import.");
/** B35: the import, reading the setting for new items. */
export const BUSY_IMPORT_SETTING_TEXT = then("Couldn't load your setting for new items.");
/** B36: the export, counting before it starts. */
export const BUSY_EXPORT_COUNT_TEXT = then("Couldn't count what you've saved.");
