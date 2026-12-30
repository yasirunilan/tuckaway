import { safeNextPath } from "@/lib/auth/routes";

import { isShareId } from "./store";

/**
 * True when the sign-in page's `next` is the share page: the person is
 * signing in on the way to a share. The sign-in page then keeps the share
 * inbox and says one more line.
 */
export function leadsToShare(next: unknown): boolean {
  const path = safeNextPath(next);
  return path === "/share" || path.startsWith("/share?");
}

/** The id of the share the sign-in page's `next` leads to, or null for any other address and for the share page without one. */
export function shareIn(next: unknown): string | null {
  if (!leadsToShare(next)) return null;
  const id = new URL(safeNextPath(next), "http://tuckaway.invalid").searchParams.get("id");
  return isShareId(id) ? id : null;
}
