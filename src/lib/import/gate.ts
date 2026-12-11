import { signedOutSince, type MarkerStore } from "./writer";

// The one check every upload of an import passes as it starts (USE-149; the
// owner's decision of 11 December 2026, and the coordinator's for its last
// round). The import page holds one gate for its life; the driver asks it
// before each upload, the first try of a file and every try after it.
//
// It opens only on a press on the page while the page is shown: "Import N
// images", once the server has created the import, or "Resume", "Try now",
// "Try 9 again" and the connection coming back, once their checks have
// passed. Either way, only if the page has stayed shown since the press. It
// closes when the page is hidden, when this device signs out ("Sign out" or
// "Sign out everywhere" leave their marker), and when another account is
// signed in. Uploads already on their way when it closes finish.
//
// Every other guard (the batch's own phase, the checks before carrying on)
// still runs; the gate is the last word, so a path that forgets one of them
// still sends nothing from a page that is hidden, was never pressed, or
// belongs to a session that was signed out.

/** Why no upload may start now. */
export type GateClosed = "hidden" | "unarmed" | "signed_out" | "account_changed";

/** A press on the page, as the page was then. */
export type Press = { readonly at: number; readonly hides: number };

export type UploadGate = {
  /** Null while an upload may start; otherwise why not. */
  closed(): GateClosed | null;
  /** The page is shown. That alone opens nothing. */
  show(): void;
  /** The page is hidden: closed until a press on the shown page arms it again. */
  hide(): void;
  /** A press, taken as it happens: a sign-out from then on closes the gate it arms. */
  press(now?: number): Press;
  /**
   * Opens the gate for `press`, when the page has stayed shown since it.
   * Returns whether it did.
   */
  arm(press: Press): boolean;
  /** Closed until the next press: the batch view that used it is gone. */
  disarm(): void;
  /** Another account is signed in: closed for good. */
  accountChanged(): void;
};

/** `markers`: where "Sign out" leaves its marker; the browser's local storage when left out. */
export function createUploadGate(markers?: MarkerStore | null): UploadGate {
  let shown = false;
  // Counts hides, so a press from before one never arms the gate.
  let hides = 0;
  let armedAt: number | null = null;
  let otherAccount = false;
  const signedOut = (since: number) => (markers === undefined ? signedOutSince(since) : signedOutSince(since, markers));

  return {
    closed() {
      if (!shown) return "hidden";
      if (otherAccount) return "account_changed";
      if (armedAt === null) return "unarmed";
      // Read on every upload: another tab may have signed out since the last.
      if (signedOut(armedAt)) return "signed_out";
      return null;
    },
    show() {
      shown = true;
    },
    hide() {
      shown = false;
      hides += 1;
      armedAt = null;
    },
    // A press while hidden can't happen; one that did could never arm it.
    press: (now = Date.now()) => ({ at: now, hides: shown ? hides : -1 }),
    arm(press) {
      // Taken while shown, with no hide since: so the page is shown now.
      if (otherAccount || press.hides !== hides) return false;
      armedAt = press.at;
      return true;
    },
    disarm() {
      armedAt = null;
    },
    accountChanged() {
      otherAccount = true;
      armedAt = null;
    },
  };
}
