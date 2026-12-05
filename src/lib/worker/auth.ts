import { createHash, timingSafeEqual } from "node:crypto";

/** A shorter secret is treated as no secret at all. */
export const MIN_SECRET_LENGTH = 32;

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

/**
 * True only when the request carries `Authorization: Bearer <CRON_SECRET>`.
 * Fails closed: with no secret configured, or a short one, nothing is allowed.
 */
export function isAuthorizedWorkerRequest(request: Request, env: Record<string, string | undefined>): boolean {
  const secret = env.CRON_SECRET;
  if (!secret || secret.length < MIN_SECRET_LENGTH) return false;

  const header = request.headers.get("authorization");
  if (!header || !header.startsWith("Bearer ")) return false;

  // Digests have one length whatever was sent, so the comparison takes the
  // same time for a wrong value of any length.
  return timingSafeEqual(digest(header.slice("Bearer ".length)), digest(secret));
}
