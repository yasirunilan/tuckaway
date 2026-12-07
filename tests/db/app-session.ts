import { AsyncLocalStorage } from "node:async_hooks";

import { createServerClient } from "@supabase/ssr";
import { inject } from "vitest";

import { cookieOptions } from "@/lib/supabase/cookie-options";

import { admin, type TestUser } from "./helpers";

// For tests that call the app's own server code with a real session. Next.js
// provides the cookie store inside a running server; here it is a Map that
// plays the browser's cookie jar. A test file wires it in with:
//
//   vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
//
// and then runs app code inside `asUser(user, ...)`.

export type Jar = Map<string, string>;
export type SessionUser = TestUser & { jar: Jar };

const local = inject("supabase");
const requests = new AsyncLocalStorage<{ jar: Jar; headers: Headers }>();

/**
 * The headers of a call from one of the app's own pages: the browser names
 * the page's origin, and it is the app's own host. A test that wants another
 * request passes its own headers to `withJar`.
 */
export const PAGE_HEADERS: Readonly<Record<string, string>> = { host: "localhost:3000", origin: "http://localhost:3000", "sec-fetch-site": "same-origin" };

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

/** The sign-in service's own client on the jar's session, as the app's server makes it: what it changes lands in the jar. */
export function clientWithJar(jar: Jar) {
  return createServerClient(local.url, local.anonKey, {
    cookieOptions,
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          if (value) jar.set(name, value);
          else jar.delete(name);
        }
      },
    },
  });
}

/** Sign an existing user in with an emailed-code session, as the app does, and keep the cookies. */
export async function signIn(user: TestUser): Promise<SessionUser> {
  const account = await admin.auth.admin.getUserById(user.id);
  const email = account.data.user?.email;
  if (!email) throw new Error("sign in: the test user has no email");
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const code = link.data.properties?.email_otp;
  if (!code) throw new Error(`sign in: ${link.error?.message}`);
  const jar: Jar = new Map();
  const { error } = await clientWithJar(jar).auth.verifyOtp({ email, token: code, type: "email" });
  if (error || jar.size === 0) throw new Error(`sign in: ${error?.message ?? "no session cookie"}`);
  return { ...user, jar };
}

export function cookieHeader(jar: Jar): string {
  return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
}
