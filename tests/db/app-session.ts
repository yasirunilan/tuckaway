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
const jars = new AsyncLocalStorage<Jar>();

/** Stands in for the `next/headers` module. */
export const nextHeaders = {
  cookies: async () => {
    const jar = jars.getStore() ?? new Map<string, string>();
    return {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      set: (name: string, value: string) => void (value ? jar.set(name, value) : jar.delete(name)),
    };
  },
};

/** Run app code as it runs for a request that carries this cookie jar. No jar: signed out. */
export function withJar<T>(jar: Jar | undefined, run: () => T): T {
  return jars.run(jar ?? new Map(), run);
}

function clientWithJar(jar: Jar) {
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
