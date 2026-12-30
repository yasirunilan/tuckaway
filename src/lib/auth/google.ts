import { hostCookieName } from "@/lib/security/cookie-mode";

import { GOOGLE_CALLBACK_PATH, GOOGLE_START_PATH, signInPathFor } from "./routes";

// "Continue with Google", stage 1 (USE-119): pure parts, shared by the two
// route handlers and the sign-in page. No imports from Next.js or Supabase,
// so the page's client code can use the notices.

/**
 * What the sign-in page says after a Google sign-in that did not finish. A
 * fixed list: the callback never shows what Google or Supabase wrote.
 * - `no_account`: Supabase refused to create an account (sign-ups are off).
 * - `cancelled`: the person said no on Google's screen.
 * - `failed`: anything else, including an address that cannot use Google
 *   (the database refuses it, and Supabase reports only a generic failure).
 * - `stopped`: the owner stopped the account (USE-116).
 * - `no_room`: a 500 while sign-ups are full or closed, most likely a new
 *   account's first sign-in with no place left (USE-106, as the email code
 *   step's NO_ROOM_AT_CODE_MESSAGE).
 */
export type GoogleNotice = "no_account" | "cancelled" | "failed" | "stopped" | "no_room";

/** The query parameter on the sign-in page that names the notice. */
export const GOOGLE_NOTICE_PARAM = "google";

/** The words, exactly as docs/DESIGN.md "Notices after Google" gives them. */
export const GOOGLE_NOTICES: Record<GoogleNotice, { first: string; second: string | null }> = {
  no_account: {
    first: "No Tuckaway account uses this Google address.",
    second: "Try a different Google account, or sign in with an email code to the address your account uses.",
  },
  cancelled: {
    first: "Google sign-in was cancelled.",
    second: null,
  },
  failed: {
    first: "Google sign-in didn't work.",
    second: "It works only with a Gmail or Google Workspace address that already has a Tuckaway account. Try again, or sign in with an email code.",
  },
  // The owner stopped this account (USE-116, docs/DESIGN.md "Limits", section 8).
  stopped: {
    first: "This account can't sign in.",
    second: "If you think this is a mistake, ask whoever runs this Tuckaway.",
  },
  // USE-106. True for a new account turned away at the cap and for one that
  // already counts and met a passing failure. The designer's words, 16 December 2026.
  no_room: {
    first: "Tuckaway couldn't sign you in just now.",
    second: "If you already have an account, try again. If you're new, Tuckaway isn't taking new accounts right now.",
  },
};

/**
 * The parameter's value on the page a press was sent back to, and on its link
 * (USE-389). It names no notice, so the page shows no line for it.
 */
export const GOOGLE_AGAIN = "again";

/**
 * The link that starts it, carrying where the sign-in leads (checked again by
 * the start step). `again`: a press was already sent back here once, so the
 * start step lets this one through (USE-389).
 */
export function googleStartPath(next: string, again = false): string {
  const params = [next === "" || next === "/" ? "" : `next=${encodeURIComponent(next)}`, again ? `${GOOGLE_NOTICE_PARAM}=${GOOGLE_AGAIN}` : ""].filter(Boolean);
  return params.length === 0 ? GOOGLE_START_PATH : `${GOOGLE_START_PATH}?${params.join("&")}`;
}

/** The notice a sign-in page address names, or null for none or any other value. */
export function googleNoticeOf(value: unknown): GoogleNotice | null {
  return typeof value === "string" && Object.hasOwn(GOOGLE_NOTICES, value) ? (value as GoogleNotice) : null;
}

/**
 * The notice for an error Supabase put on the callback address. Only fixed
 * codes are compared; `error_description` is free text from Google or
 * Supabase and is never read.
 */
export function noticeForCallbackError(error: string | null, errorCode: string | null): GoogleNotice {
  if (errorCode === "signup_disabled") return "no_account";
  // Before "cancelled": the service may send a ban as `access_denied` too.
  if (errorCode === "user_banned") return "stopped";
  if (error === "access_denied" || errorCode === "access_denied") return "cancelled";
  return "failed";
}

/** The sign-in page with a notice, or after a press that was sent back once, leading back to `next` (already checked with safeNextPath). */
export function googleNoticePath(next: string, notice: GoogleNotice | typeof GOOGLE_AGAIN): string {
  const path = signInPathFor(next);
  return `${path}${path.includes("?") ? "&" : "?"}${GOOGLE_NOTICE_PARAM}=${notice}`;
}

/** Where Supabase sends the browser back to, on the address the visitor used. */
export function callbackAddress(origin: string): string {
  return `${origin}${GOOGLE_CALLBACK_PATH}`;
}

/**
 * Whether `url` is Supabase's own authorize endpoint for this project: the
 * same origin as the project's address, and that path. The start step
 * redirects nowhere else, whatever the library hands back.
 */
export function isSupabaseAuthorizeUrl(url: unknown, supabaseUrl: string): boolean {
  if (typeof url !== "string") return false;
  try {
    const target = new URL(url);
    const project = new URL(supabaseUrl);
    return target.origin === project.origin && target.pathname === "/auth/v1/authorize" && target.username === "" && target.password === "";
  } catch {
    return false;
  }
}

/** How long the after-sign-in cookie and the code verifier last, in seconds. Supabase's own code lasts 5 minutes. */
export const GOOGLE_FLOW_SECONDS = 600;

/** The base name of the cookie that carries `next` through Google. */
export const AFTER_SIGN_IN_COOKIE_BASE = "tuckaway-after-sign-in";

/**
 * The cookie that carries where to go after a Google sign-in. Its own cookie,
 * not part of the return address: Supabase's redirect list holds exact
 * addresses only (threat 38), and the value is checked with safeNextPath both
 * when it is written and when it is read.
 *
 * `__Host-` and `Secure` in production, like the session (USE-70).
 * `SameSite=Lax`, not Strict: the return from Supabase is a cross-site
 * top-level GET, which carries Lax cookies and not Strict ones.
 */
export function afterSignInCookie(secure: boolean) {
  return {
    name: hostCookieName(AFTER_SIGN_IN_COOKIE_BASE, secure),
    options: { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge: GOOGLE_FLOW_SECONDS } as const,
  };
}

/**
 * Whether a cookie holds a PKCE code verifier of the session cookie `base`:
 * the fixed key the exchange reads, auth-js's per-flow slots, and its index
 * of them (`@supabase/ssr`'s cookies.js). Chunks (`.0`, `.1`…) included.
 */
export function isVerifierCookie(name: string, base: string): boolean {
  if (!name.startsWith(`${base}-`)) return false;
  const rest = name.slice(base.length).replace(/\.\d+$/, "");
  return rest === "-code-verifier" || rest === "-flows-code-verifier" || /^-flow-[A-Za-z0-9_-]{8,64}-code-verifier$/.test(rest);
}

/** The name of the verifier cookie the exchange reads. */
export function verifierCookieName(base: string): string {
  return `${base}-code-verifier`;
}
