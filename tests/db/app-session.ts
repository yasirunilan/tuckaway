import { AsyncLocalStorage } from "node:async_hooks";

import { createServerClient, type CookieOptions, type CookieOptionsWithName } from "@supabase/ssr";
import { expect, inject } from "vitest";

import { cookieOptions, SESSION_CONTENT, sessionCookieOptions } from "@/lib/supabase/cookie-options";

import { admin, type TestUser } from "./helpers";

// For tests that call the app's own server code with a real session. Next.js
// provides the cookie store inside a running server; here it is a Map that
// plays the browser's cookie jar. A test file wires it in with:
//
//   vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
//
// and then runs app code inside `asUser(user, ...)`.

export type Jar = Map<string, string>;
/** One cookie the sign-in library wrote, with the attributes it asked for. */
export type CookieWrite = { name: string; value: string; options: CookieOptions };
/**
 * A signed-in user. `cookieOptions` is the mode the session was written in:
 * the app's own under vitest (no prefix), or a production build's when signed
 * in with `{ secure: true }`. `writes` is every cookie the sign-in wrote.
 */
export type SessionUser = TestUser & { jar: Jar; cookieOptions: CookieOptionsWithName; writes: CookieWrite[] };

/** How the app wrote the cookie before USE-409, with the account's details beside the tokens. Browsers still hold such cookies. */
export const BEFORE = "user-and-tokens";
type Content = typeof SESSION_CONTENT | typeof BEFORE;

const local = inject("supabase");
const requests = new AsyncLocalStorage<{ jar: Jar; headers: Headers }>();

/**
 * The headers of a call from one of the app's own pages: the browser names
 * the page's origin, and it is the app's own host and scheme. Next.js names
 * the scheme itself, as `http` for `next dev` on this computer (USE-182). A
 * test that wants another request passes its own headers to `withJar`.
 */
export const PAGE_HEADERS: Readonly<Record<string, string>> = {
  host: "localhost:3000",
  "x-forwarded-proto": "http",
  origin: "http://localhost:3000",
  "sec-fetch-site": "same-origin",
};

/** Stands in for the `next/headers` module. */
export const nextHeaders = {
  cookies: async () => {
    const jar = requests.getStore()?.jar ?? new Map<string, string>();
    return {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      set: (name: string, value: string) => void (value ? jar.set(name, value) : jar.delete(name)),
    };
  },
  headers: async () => requests.getStore()?.headers ?? new Headers(PAGE_HEADERS),
};

/**
 * Run app code as it runs for a request that carries this cookie jar. No jar:
 * signed out. `headers` are the request's other headers, a same-origin page
 * request unless given.
 */
export function withJar<T>(jar: Jar | undefined, run: () => T, headers: Record<string, string> = PAGE_HEADERS): T {
  return requests.run({ jar: jar ?? new Map(), headers: new Headers(headers) }, run);
}

/**
 * The sign-in service's own client on the jar's session, as the app's server
 * makes it: what it changes lands in the jar, and in `writes` when given.
 * `options` is the cookie mode, the app's own under vitest unless given, and
 * `encode` what the cookie holds.
 */
export function clientWithJar(jar: Jar, options: CookieOptionsWithName = cookieOptions, writes?: CookieWrite[], encode: Content = SESSION_CONTENT) {
  return createServerClient(local.url, local.anonKey, {
    cookieOptions: options,
    cookies: {
      encode,
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll(cookiesToSet) {
        for (const { name, value, options: written } of cookiesToSet) {
          writes?.push({ name, value, options: written });
          if (value) jar.set(name, value);
          else jar.delete(name);
        }
      },
    },
  });
}

/**
 * Sign an existing user in with an emailed-code session, as the app does, and
 * keep the cookies. `secure: true` writes them as a production build does
 * (`__Host-tuckaway-auth-token`), for tests against the built app. `encode`
 * writes them as an earlier version of the app did.
 */
export async function signIn(user: TestUser, { secure = false, encode = SESSION_CONTENT }: { secure?: boolean; encode?: Content } = {}): Promise<SessionUser> {
  const account = await admin.auth.admin.getUserById(user.id);
  const email = account.data.user?.email;
  if (!email) throw new Error("sign in: the test user has no email");
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const code = link.data.properties?.email_otp;
  if (!code) throw new Error(`sign in: ${link.error?.message}`);
  const jar: Jar = new Map();
  const writes: CookieWrite[] = [];
  const options = secure ? sessionCookieOptions(true) : cookieOptions;
  const { error } = await clientWithJar(jar, options, writes, encode).auth.verifyOtp({ email, token: code, type: "email" });
  if (error || jar.size === 0) throw new Error(`sign in: ${error?.message ?? "no session cookie"}`);
  return { ...user, jar, cookieOptions: options, writes };
}

export function cookieHeader(jar: Jar): string {
  return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
}

/** What a session's access token says. */
export function claimsOf(accessToken: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString("utf8")) as Record<string, unknown>;
}

/** Everything an access token says about its session (USE-409): the account's id and address, and how and when it was signed in. */
export const SESSION_CLAIMS = ["aal", "amr", "aud", "email", "exp", "iat", "is_anonymous", "iss", "phone", "role", "session_id", "sub"];

/** An access token says exactly that, and so nothing of the account's stored details. */
export function expectShortToken(accessToken: string): void {
  expect(Object.keys(claimsOf(accessToken)).sort()).toEqual(SESSION_CLAIMS);
}
