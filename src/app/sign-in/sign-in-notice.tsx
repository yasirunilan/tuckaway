import { CheckCircleIcon, InfoIcon } from "@/components/icons";
import type { SignInNotice } from "@/lib/auth/ended-marker";

// The line above "Sign in" after a sign-out from elsewhere or everywhere
// (USE-48, docs/DESIGN.md "After signing out everywhere"). No box, no close
// button, and not in `danger`: being signed out is expected.

const LINES: Record<Exclude<SignInNotice, null>, { first: string; second: string }> = {
  everywhere: {
    first: "Signed out on every device.",
    // With the per-request session check, awaiting the owner's decision
    // (USE-48, question 1). Without it: "Other devices may stay signed in for up to an hour."
    second: "Each one needs a new code to get back in.",
  },
  ended: {
    first: "You were signed out on this device.",
    // "expect", not "do" (USE-49): turning the authenticator app on elsewhere
    // signs this device out too, and the owner did do that.
    second: "Sign in again to continue. If you didn't expect this, sign in and check your capture tokens in Settings.",
  },
};

/** The line, or nothing. Drawn inside the page's polite status region, so it is announced once. */
export function SignInNoticeLine({ notice }: { notice: SignInNotice }) {
  if (notice === null) return null;
  const { first, second } = LINES[notice];
  const Icon = notice === "everywhere" ? CheckCircleIcon : InfoIcon;
  return (
    <div className="mt-6 flex items-start gap-2">
      <Icon className="mt-0.5" />
      <div>
        <p className="text-label font-medium">{first}</p>
        <p className="text-meta text-muted">{second}</p>
      </div>
    </div>
  );
}
