import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";

import { reviewSettings, type ReviewSettings } from "./review-settings";
import { removeCodeSpacing } from "./sign-in-state";

// USE-110: whether a sign-in is the review pair, the review account's address
// with the review code (threat 196). Asked by the sign-in server function with
// what was typed, before the code's format is checked. Anything but the exact
// pair goes on as before: the review code has 24 digits, so with any other
// address it fails the 10-digit format check, as 24 typed digits always have.
//
// Holds no key. The code is only hashed and compared here, never logged,
// returned or drawn.

type Compare = (a: Buffer, b: Buffer) => boolean;

export type ReviewCodeDeps = {
  /** The deployment's settings. The app's own by default, read on each call. */
  env?: Readonly<Record<string, string | undefined>>;
  /** For tests, to count the comparisons. Node's constant-time comparison by default. */
  compare?: Compare;
};

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

let unusableReported = false;

/**
 * The settings, or null when the review sign-in is off. Never throws:
 * next.config.ts refuses to start with settings that aren't usable, so an
 * error here means they changed under a running server. The sign-in is then
 * off, and one line says so, once per server, without the values.
 */
function settingsOrOff(env: Readonly<Record<string, string | undefined>>): ReviewSettings | null {
  try {
    return reviewSettings(env);
  } catch {
    if (!unusableReported) {
      unusableReported = true;
      console.error(JSON.stringify({ source: "auth", event: "review_settings", outcome: "unusable" }));
    }
    return null;
  }
}

/** Whether the review sign-in is on: the code's setting is set, and usable. Says nothing about the code. */
export function reviewSignInOn(deps: ReviewCodeDeps = {}): boolean {
  return settingsOrOff(deps.env ?? process.env) !== null;
}

/**
 * The review account's address from the settings, when `email` (as
 * `emailSchema` gives it: trimmed and lower case) and `code` (as typed) are
 * the review pair; otherwise null. Spaces and invisible characters in the code
 * are dropped first, as for an emailed code.
 *
 * The address and the code are compared as SHA-256 digests, in constant time,
 * and both comparisons always run, so how long it takes says nothing about
 * which of the two differs.
 */
export function reviewPair(email: string, code: unknown, deps: ReviewCodeDeps = {}): string | null {
  const settings = settingsOrOff(deps.env ?? process.env);
  if (settings === null) return null;
  const compare = deps.compare ?? timingSafeEqual;
  const typed = typeof code === "string" ? removeCodeSpacing(code) : "";
  const sameAddress = compare(digest(email), digest(settings.email));
  const sameCode = compare(digest(typed), digest(settings.code));
  return sameAddress && sameCode ? settings.email : null;
}
