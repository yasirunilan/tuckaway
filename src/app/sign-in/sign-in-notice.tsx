import { BesideLine } from "@/components/beside-line";
import { CheckCircleIcon, ErrorIcon, InfoIcon } from "@/components/icons";
import type { SignInNotice } from "@/lib/auth/ended-marker";
import { GOOGLE_NOTICES } from "@/lib/auth/google";

// The line above "Sign in" after a sign-out from elsewhere or everywhere
// (USE-48, docs/DESIGN.md "After signing out everywhere"), after deleting the
// account (USE-105, "Delete your account", section 3), or after a Google
// sign-in that did not finish (USE-119, "Notices after Google"). No box, no
// close button. Only a failed Google sign-in is in `danger`: being signed
// out, cancelling, and an address with no account are not errors.

type Line = { first: string; second: string | null; icon: "done" | "info" | "error" };

const LINES: Record<Exclude<SignInNotice, null>, Line> = {
  everywhere: {
    first: "Signed out on every device.",
    // With the per-request session check, awaiting the owner's decision
    // (USE-48, question 1). Without it: "Other devices may stay signed in for up to an hour."
    second: "Each one needs a new code to get back in.",
    icon: "done",
  },
  ended: {
    first: "You were signed out on this device.",
    // "expect", not "do" (USE-49): turning the authenticator app on elsewhere
    // signs this device out too, and the owner did do that.
    second: "Sign in again to continue. If you didn't expect this, sign in and check your capture tokens in Settings.",
    icon: "info",
  },
  // USE-105: after "Delete account", confirmed by the server, or not known because the reply was lost.
  deleted: {
    first: "Your account is deleted.",
    second: "Its images are removed from storage within about a day. Every device is signed out.",
    icon: "done",
  },
  maybe_deleted: {
    first: "You're signed out.",
    second: "Your account may have been deleted just before the connection was lost. If you sign in and it wasn't, Delete account is still in Settings.",
    icon: "info",
  },
  no_account: { ...GOOGLE_NOTICES.no_account, icon: "info" },
  cancelled: { ...GOOGLE_NOTICES.cancelled, icon: "info" },
  failed: { ...GOOGLE_NOTICES.failed, icon: "error" },
  // In the step's error slot, as the code step shows it (docs/DESIGN.md, "Limits", section 8).
  stopped: { ...GOOGLE_NOTICES.stopped, icon: "error" },
  // Not an error: as the email code step shows it (USE-106).
  no_room: { ...GOOGLE_NOTICES.no_room, icon: "info" },
};

// While sign-ups are open (USE-106), "no account" also points to the
// create-account step, which makes accounts by email only.
const NO_ACCOUNT_WHILE_OPEN = "Try a different Google account, or sign in with an email code. New to Tuckaway? Create an account with your email first.";

/**
 * The line, or nothing. Drawn inside the page's polite status region, so it
 * is announced once. `signUps`: sign-ups are open.
 */
export function SignInNoticeLine({ notice, signUps = false }: { notice: SignInNotice; signUps?: boolean }) {
  if (notice === null) return null;
  const { first, icon } = LINES[notice];
  const second = notice === "no_account" && signUps ? NO_ACCOUNT_WHILE_OPEN : LINES[notice].second;
  const error = icon === "error";
  const Icon = icon === "done" ? CheckCircleIcon : error ? ErrorIcon : InfoIcon;
  return (
    <div data-fade-in className={error ? "mt-6 flex items-start gap-2 text-danger" : "mt-6 flex items-start gap-2"}>
      <BesideLine text="label">
        <Icon />
      </BesideLine>
      <div>
        <p className="text-label font-medium">{first}</p>
        {second === null ? null : <p className="text-meta text-muted">{second}</p>}
      </div>
    </div>
  );
}
