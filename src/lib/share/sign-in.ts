import { safeNextPath } from "@/lib/auth/routes";

/**
 * True when the sign-in page's `next` is the share page: the person is
 * signing in on the way to a share. The sign-in page then keeps the share
 * inbox and says one more line.
 */
export function leadsToShare(next: unknown): boolean {
  const path = safeNextPath(next);
  return path === "/share" || path.startsWith("/share?");
}
