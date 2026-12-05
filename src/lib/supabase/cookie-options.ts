import type { CookieOptionsWithName } from "@supabase/ssr";

/**
 * Shared by the server client and the proxy client so both write the session
 * cookie the same way.
 *
 * httpOnly differs from the library default on purpose: no browser Supabase
 * client exists, so page scripts never need the session and must not be able
 * to read it. The lifetime is left at the library default (400 days), which is
 * what keeps the owner signed in after the browser is closed.
 */
export const cookieOptions: CookieOptionsWithName = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  path: "/",
};
