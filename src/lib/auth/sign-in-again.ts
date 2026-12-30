import { unstable_rethrow } from "next/navigation";

import { forgetSignedIn } from "@/lib/share/sign-out";

import { signInAgain } from "./actions";
import { safeNextPath, signInAgainPathFor } from "./routes";

/**
 * Whether a server function call that threw met the network, and not the
 * app. A network failure rejects with a TypeError; any other rejection means
 * something answered instead of the function, which on these pages is the
 * sign-in gate turning the request away: the session ended, or the sign-in
 * was finished elsewhere.
 */
export function failedOnTheNetwork(error: unknown): boolean {
  return error instanceof TypeError;
}

/**
 * "Sign in again", "Use a different account" and "Start again", from a form.
 * The server function ends this browser's session and loads the email step.
 * When nothing is left of the session, the sign-in gate turns the post away
 * before the function runs; the email step is then loaded directly, which is
 * where the function leads anyway. In the browser only.
 *
 * This is no sign-out: what this phone keeps to be saved later waits for the
 * same person to be back (USE-389).
 */
export async function signInAgainFromForm(formData: FormData): Promise<void> {
  await forgetSignedIn();
  try {
    await signInAgain(formData);
  } catch (error) {
    // Success is a redirect, which Next.js delivers as a rejection that must reach the router.
    unstable_rethrow(error);
    window.location.assign(signInAgainPathFor(safeNextPath(formData.get("next"))));
  }
}
