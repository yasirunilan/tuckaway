import "server-only";

import { createServerClient, type CookieOptions, type CookieOptionsWithName } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { isSessionCookie, SESSION_CONTENT } from "@/lib/supabase/cookie-options";

import {
  afterSignInCookie,
  callbackAddress,
  GOOGLE_AGAIN,
  GOOGLE_FLOW_SECONDS,
  GOOGLE_NOTICE_PARAM,
  googleNoticePath,
  isSupabaseAuthorizeUrl,
  isVerifierCookie,
  noticeForCallbackError,
  verifierCookieName,
} from "./google";
import { markerDeletions, markerNames } from "./marker-cookies";
import { refusedForRoom } from "./no-room";
import { appCodePathFor, safeNextPath, signInPathFor } from "./routes";

/** The setting that shows "Continue with Google" and opens its two steps. */
export const GOOGLE_SIGN_IN_SETTING = "GOOGLE_SIGN_IN";

/**
 * Whether this deployment offers "Continue with Google": exactly `on`.
 * Off by default, so a deployment whose Supabase project has no Google
 * provider shows no button that cannot work (docs/DESIGN.md). Turned on
 * after the provider is set up (README, "Continue with Google").
 */
export function googleSignInEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[GOOGLE_SIGN_IN_SETTING] === "on";
}

/**
 * The one-time code Supabase puts on the callback: a UUID. Anything else is
 * refused before Supabase is asked, because every exchange counts against
 * the app server's allowance at Supabase's token endpoint, which every
 * visitor's session refresh shares (threat 201).
 */
export const callbackCodeSchema = z.uuid();

// "Continue with Google", stage 1 (USE-119): the two route handlers' work,
// with the request's cookies and the settings passed in so tests can give
// their own. Supabase's PKCE flow:
//
//   GET /sign-in/google            the sign-in page's plain link
//     -> 303 to <project>.supabase.co/auth/v1/authorize, with the code
//        challenge; the verifier stays in this browser's cookie
//     -> Google -> Supabase's own callback
//   GET /sign-in/google/callback   ?code=<one-time code> or ?error_code=…
//     -> the code and this browser's verifier exchanged for a session
//
// A code made in someone else's browser cannot be exchanged in this one,
// which does not hold its verifier, so a planted code signs nobody in
// (threat 201). Nothing here reads the URL fragment or `error_description`.

type Cookie = { name: string; value: string };
type CookieToSet = { name: string; value: string; options: CookieOptions };

export type GoogleFlowSettings = {
  supabaseUrl: string;
  publishableKey: string;
  /** The session cookie's options; its name is the base of the verifier cookies' names. */
  cookieOptions: CookieOptionsWithName;
  /** Production: `__Host-` names and `Secure`, as the session cookie. */
  secure: boolean;
  /** `googleSignInEnabled()`. Off: both steps go back to the plain sign-in page and ask Supabase nothing. */
  enabled: boolean;
  /** Tests only: Supabase's endpoints, mocked. */
  fetch?: typeof fetch;
};

/** The callback's settings: those of the start step, and how to ask `public.sign_up_state()`, as a visitor, after a 500 only (no-room.ts). It may throw. */
export type GoogleCallbackSettings = GoogleFlowSettings & { signUpState: () => Promise<unknown> };

// Only an error code is logged: never the address, the one-time code, a
// token, or any text Google or Supabase wrote.
function logFailure(what: string, error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(`${what} failed: ${typeof code === "string" && /^[a-z0-9_]{1,64}$/.test(code) ? code : "unknown"}`);
}

/**
 * `ask`, but the answer to the code exchange comes without Google's own
 * tokens. Supabase passes them on beside the session, and the library would
 * keep them in the session cookie, which holds only what the app reads
 * (USE-409). Every other answer, a refusal too, passes unread.
 */
function withoutGoogleTokens(ask: typeof fetch): typeof fetch {
  return async (input, init) => {
    const response = await ask(input, init);
    const url = new URL(input instanceof Request ? input.url : input);
    if (!response.ok || !url.pathname.endsWith("/token") || url.searchParams.get("grant_type") !== "pkce") return response;
    // Read from a copy, so the library meets an answer that isn't JSON as it came.
    const answer: unknown = await response.clone().json().catch(() => null);
    if (typeof answer !== "object" || answer === null) return response;
    return Response.json({ ...answer, provider_token: undefined, provider_refresh_token: undefined }, { status: response.status });
  };
}

/** A client that reads the request's cookies and collects what it would write, for the reply. */
function client(settings: GoogleFlowSettings, cookies: Cookie[], pending: CookieToSet[]) {
  return createServerClient(settings.supabaseUrl, settings.publishableKey, {
    cookieOptions: settings.cookieOptions,
    cookies: {
      encode: SESSION_CONTENT,
      getAll: () => cookies,
      setAll(cookiesToSet) {
        pending.push(...cookiesToSet);
      },
    },
    ...(settings.fetch ? { global: { fetch: settings.fetch } } : {}),
  });
}

function baseName(settings: GoogleFlowSettings): string {
  const name = settings.cookieOptions.name;
  if (typeof name !== "string" || name === "") throw new Error("The session cookie has no name.");
  return name;
}

/** How many parts (`.0` to `.4`) of an older session cookie a new session clears: a session was one or two parts before USE-409, and is one since. */
const SESSION_PARTS = 5;

/** Attributes for deleting one of this flow's cookies: a `__Host-` cookie is only replaced by one with the same prefix rules. */
function removal(settings: GoogleFlowSettings): CookieOptions {
  return { path: "/", secure: settings.secure, httpOnly: true, sameSite: "lax", maxAge: 0 };
}

// A host name, or an IPv6 address in brackets, with an optional port. Nothing
// that could carry a path, a user name or a second address.
const HOST_SHAPE = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*|\[[0-9a-f:.]+\])(?::\d{1,5})?$/;

/**
 * The app's own address as the visitor used it, read the way origin.ts and
 * Next.js's server actions read it: `X-Forwarded-Host` when the platform set
 * it, otherwise `Host`. A page on another site cannot set either on the
 * visitor's request, and a visitor who sends their own only sends themselves
 * to an address Supabase does not list (threat 38). Null for anything that is
 * not plainly a host.
 */
export function appOrigin(request: NextRequest): string | null {
  const first = (value: string | null) => value?.split(",")[0]?.trim() || "";
  const host = (first(request.headers.get("x-forwarded-host")) || first(request.headers.get("host")) || request.nextUrl.host).toLowerCase();
  const scheme = (first(request.headers.get("x-forwarded-proto")) || request.nextUrl.protocol.replace(/:$/, "")).toLowerCase();
  if (!HOST_SHAPE.test(host) || (scheme !== "https" && scheme !== "http")) return null;
  return `${scheme}://${host}`;
}

/**
 * A 303 to a path of this app (`to` always starts with one "/"): the browser
 * follows with a GET, whatever brought it here. The address is relative, so
 * the browser stays on the host it used. An absolute one would be built from
 * `request.url`, where `next start` and `next dev` put the address they listen
 * on, and localhost for 127.0.0.1, whatever host the visitor used. Their
 * cookies would then be left behind.
 */
function redirect(to: string): NextResponse {
  return new NextResponse(null, { status: 303, headers: { Location: to } });
}

/**
 * GET /sign-in/google. Starts Supabase's Google flow for this browser and
 * sends it to Supabase's authorize endpoint, and nowhere else.
 */
export async function startGoogleSignIn(request: NextRequest, cookies: Cookie[], settings: GoogleFlowSettings): Promise<NextResponse> {
  const base = baseName(settings);
  // Checked when written, and again when read on the way back.
  const next = safeNextPath(request.nextUrl.searchParams.get("next"));
  if (!settings.enabled) return redirect(signInPathFor(next));
  // A sign-out's marker is still there, so the sign-in page hasn't cleared
  // this device yet: the link is a plain one, and a quick press can leave
  // before the page's script runs. The browser goes back there once, and that
  // page's link says so (USE-389). A link that says so without having been
  // sent back only skips this, and the return step deletes the markers anyway.
  const again = request.nextUrl.searchParams.get(GOOGLE_NOTICE_PARAM) === GOOGLE_AGAIN;
  const markers = markerNames(settings.secure);
  if (!again && cookies.some(({ name }) => markers.includes(name))) return redirect(googleNoticePath(next, GOOGLE_AGAIN));
  const pending: CookieToSet[] = [];
  const supabase = client(settings, cookies, pending);

  let response: NextResponse | null = null;
  // The proxy passes a session that has given only the email code on to this
  // path without its cookies, so a session seen here is a complete one.
  if (cookies.some(({ name }) => isSessionCookie(name, settings.cookieOptions))) {
    try {
      const { data } = await supabase.auth.getClaims();
      if (typeof data?.claims.sub === "string" && data.claims.sub !== "") response = redirect("/");
    } catch (error) {
      logFailure("Google sign-in, session", error);
    }
  }

  let authorizeUrl: string | null = null;
  const origin = appOrigin(request);
  if (response === null && origin !== null) {
    try {
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          // An exact address, listed in Supabase's redirect URLs (threat 38).
          // `next` is not in it: it travels in its own cookie.
          redirectTo: callbackAddress(origin),
          skipBrowserRedirect: true,
          // Lets a person with several Google accounts pick the one whose
          // address has the Tuckaway account.
          queryParams: { prompt: "select_account" },
        },
      });
      if (error) logFailure("Google sign-in, start", error);
      else authorizeUrl = data.url;
    } catch (error) {
      logFailure("Google sign-in, start", error);
    }
    if (authorizeUrl !== null && isSupabaseAuthorizeUrl(authorizeUrl, settings.supabaseUrl)) {
      response = NextResponse.redirect(authorizeUrl, 303);
    } else {
      if (authorizeUrl !== null) logFailure("Google sign-in, start", { code: "unexpected_authorize_address" });
      authorizeUrl = null;
      response = redirect(googleNoticePath(next, "failed"));
    }
  }
  if (response === null) {
    // No usable address of the app's own to come back to.
    logFailure("Google sign-in, start", { code: "unusable_host" });
    response = redirect(googleNoticePath(next, "failed"));
  }

  for (const { name, value, options } of pending) {
    if (isVerifierCookie(name, base)) {
      // The flow is not going ahead: no verifier is left behind for it.
      if (authorizeUrl === null && value !== "") continue;
      // Useless once Supabase's 5-minute code has expired, so it does not sit
      // in the browser for the library's default of 400 days when the person
      // never comes back. A removal keeps its maxAge of 0.
      response.cookies.set(name, value, value === "" ? options : { ...options, maxAge: GOOGLE_FLOW_SECONDS });
    } else {
      response.cookies.set(name, value, options);
    }
  }

  const after = afterSignInCookie(settings.secure);
  if (authorizeUrl !== null && next !== "/") response.cookies.set(after.name, next, after.options);
  else if (cookies.some(({ name }) => name === after.name)) response.cookies.set(after.name, "", removal(settings));
  return response;
}

/**
 * GET /sign-in/google/callback. Exchanges Supabase's one-time code and this
 * browser's verifier for a session, then goes where the sign-in was leading:
 * to the app-code step first for an account with an authenticator app.
 * Every outcome clears the verifier and the after-sign-in cookie.
 */
export async function finishGoogleSignIn(request: NextRequest, cookies: Cookie[], settings: GoogleCallbackSettings): Promise<NextResponse> {
  const base = baseName(settings);
  const after = afterSignInCookie(settings.secure);
  const next = safeNextPath(cookies.find(({ name }) => name === after.name)?.value);
  const params = request.nextUrl.searchParams;
  const pending: CookieToSet[] = [];

  let to: string;
  const error = params.get("error");
  const errorCode = params.get("error_code");
  const code = callbackCodeSchema.safeParse(params.get("code"));
  if (!settings.enabled) {
    to = signInPathFor(next);
  } else if (error !== null || errorCode !== null) {
    // Compared with fixed values only; not logged, since anyone can put
    // anything in the address.
    to = googleNoticePath(next, noticeForCallbackError(error, errorCode));
  } else if (!code.success || !cookies.some(({ name }) => name === verifierCookieName(base))) {
    // Not sent to Supabase: a code of the wrong shape, or a browser that
    // never started this flow, cannot succeed, and each exchange uses the
    // allowance that every visitor's session refresh shares (threat 201).
    to = googleNoticePath(next, "failed");
  } else {
    const asking = { ...settings, fetch: withoutGoogleTokens(settings.fetch ?? fetch) };
    to = await exchange(client(asking, cookies, pending), code.data, next, settings.signUpState);
  }

  const response = redirect(to);
  // The new session, and the library's own removal of the verifier it read.
  for (const { name, value, options } of pending) {
    if (!isVerifierCookie(name, base)) response.cookies.set(name, value, options);
  }
  // A session that had given only the email code reaches this step with its
  // cookies taken off the request by the proxy, so the library cannot see
  // them to replace them. Any part of the session cookie the new session did
  // not write is cleared, so an older session stored whole or in other parts
  // cannot be read in place of the new one.
  const written = new Set(pending.filter(({ name, value }) => value !== "" && isSessionCookie(name, settings.cookieOptions)).map(({ name }) => name));
  if (written.size > 0) {
    for (const name of [base, ...Array.from({ length: SESSION_PARTS }, (_, index) => `${base}.${index}`)]) {
      if (!written.has(name)) response.cookies.set(name, "", removal(settings));
    }
    // As after an email code (verifyCode in actions.ts): no marker of an
    // earlier session can clear anything in this one (USE-389).
    for (const { name, value, options } of markerDeletions(settings.secure)) response.cookies.set(name, value, options);
  }
  // The library removes only the verifier it read, and on a failed exchange
  // not even that, so every verifier this browser holds is cleared here.
  // A second tab's flow started at the same time fails and is started again.
  for (const { name } of cookies) {
    if (isVerifierCookie(name, base) || name === after.name) response.cookies.set(name, "", removal(settings));
  }
  return response;
}

async function exchange(supabase: ReturnType<typeof client>, code: string, next: string, signUpState: () => Promise<unknown>): Promise<string> {
  try {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (error || !data.session) {
      logFailure("Google sign-in", error ?? { code: "no_session" });
      // The owner stopped this account (USE-116).
      if (error?.code === "user_banned") return googleNoticePath(next, "stopped");
      // A new account's first sign-in with no place left, as at the email
      // code step (USE-106, decision 136).
      if (error && (await refusedForRoom(error, signUpState))) return googleNoticePath(next, "no_room");
      return googleNoticePath(next, "failed");
    }
    // Which level the account needs, asked with the new access token, as
    // after an email code (verifyCode in actions.ts). If it cannot say, the
    // proxy sends the session to the app-code step anyway.
    const level = await supabase.auth.mfa.getAuthenticatorAssuranceLevel(data.session.access_token);
    if (level.error) logFailure("Google sign-in level check", level.error);
    const needsAppCode = level.data?.currentLevel === "aal1" && level.data.nextLevel === "aal2";
    return needsAppCode ? appCodePathFor(next) : next;
  } catch (error) {
    logFailure("Google sign-in", error);
    return googleNoticePath(next, "failed");
  }
}
