import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { reviewSignInOn } from "./review-code";

/**
 * Whether the signed-in account is the review account (USE-110), for the lines
 * Settings, the delete page and home show it. Asked of the database with the
 * person's own session (`my_review_account`, which answers for `auth.uid()`
 * only), and only while the review sign-in is on: with the code's setting
 * blank nothing is asked, and the answer is false.
 *
 * Never throws. Null when it could not be read, with one line holding the
 * error code (`report`, for a caller that logs its failures its own way): home
 * then shows no notice, and the other screens their usual controls, which the
 * database refuses the review account anyway.
 */
export async function readReviewAccount(
  supabase: Pick<SupabaseClient, "rpc">,
  on: () => boolean = reviewSignInOn,
  report: (error: unknown) => void = logUnread,
): Promise<boolean | null> {
  if (!on()) return false;
  const unread = (error: unknown) => {
    report(error);
    return null;
  };
  try {
    const { data, error } = await supabase.rpc("my_review_account");
    if (error) return unread(error);
    return typeof data === "boolean" ? data : unread(null);
  } catch (error) {
    return unread(error);
  }
}

function logUnread(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  console.log(JSON.stringify({ source: "auth", event: "review_account", outcome: "unread", code: typeof code === "string" && /^[A-Za-z0-9_]{1,20}$/.test(code) ? code : "unknown" }));
}
