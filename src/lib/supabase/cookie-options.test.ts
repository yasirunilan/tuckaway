import { createChunks } from "@supabase/ssr";
import { afterEach, describe, expect, it, vi } from "vitest";

import { isSessionCookie, legacySessionCookieName, sessionCookieOptions } from "./cookie-options";

// The session cookie's name and attributes in each mode (USE-70, threat 185):
// `__Host-tuckaway-auth-token` with `Secure` in a production build, and
// `tuckaway-auth-token` without it under `next dev` and in tests.

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const PRODUCTION = sessionCookieOptions(true);
const LOCAL = sessionCookieOptions(false);

describe("the session cookie's options", () => {
  it("are the __Host- name, Secure, HttpOnly, Lax and Path=/ in production, with no domain", () => {
    expect(PRODUCTION).toEqual({ name: "__Host-tuckaway-auth-token", secure: true, httpOnly: true, sameSite: "lax", path: "/" });
    expect(PRODUCTION).not.toHaveProperty("domain");
  });

  it("are the plain name without Secure otherwise, so local development works over http", () => {
    expect(LOCAL).toEqual({ name: "tuckaway-auth-token", secure: false, httpOnly: true, sameSite: "lax", path: "/" });
    expect(LOCAL).not.toHaveProperty("domain");
  });

  it("carry the prefix exactly when they are Secure, always at Path=/ and never with a domain", () => {
    for (const options of [PRODUCTION, LOCAL]) {
      expect(options.name!.startsWith("__Host-")).toBe(options.secure);
      expect(options.path).toBe("/");
      expect(options.domain).toBeUndefined();
    }
  });

  it.each([
    ["production", "__Host-tuckaway-auth-token", true],
    ["development", "tuckaway-auth-token", false],
    ["test", "tuckaway-auth-token", false],
  ])("follow NODE_ENV %s in the options the app uses", async (mode, name, secure) => {
    vi.stubEnv("NODE_ENV", mode);
    vi.resetModules();
    const { cookieOptions } = await import("./cookie-options");
    expect(cookieOptions).toMatchObject({ name, secure, httpOnly: true, path: "/" });
  });
});

describe("which cookies are the session's", () => {
  it("in production, the __Host- name and its numbered chunks only", () => {
    for (const name of ["__Host-tuckaway-auth-token", "__Host-tuckaway-auth-token.0", "__Host-tuckaway-auth-token.12"]) {
      expect(isSessionCookie(name, PRODUCTION), name).toBe(true);
    }
  });

  it("in production, not a planted or look-alike name", () => {
    for (const name of [
      "tuckaway-auth-token",
      "tuckaway-auth-token.0",
      "sb-127-auth-token",
      "sb-127-auth-token.0",
      "__host-tuckaway-auth-token",
      "%5F%5FHost-tuckaway-auth-token",
      "x__Host-tuckaway-auth-token",
      "__Host-tuckaway-auth-token-code-verifier",
      "__Host-tuckaway-auth-token.01",
      "__Host-tuckaway-auth-token.",
      "__Host-tuckaway-auth-token.x",
    ]) {
      expect(isSessionCookie(name, PRODUCTION), name).toBe(false);
    }
  });

  it("otherwise, the plain name and its chunks, and not the prefixed or the old one", () => {
    for (const name of ["tuckaway-auth-token", "tuckaway-auth-token.0", "tuckaway-auth-token.3"]) expect(isSessionCookie(name, LOCAL), name).toBe(true);
    for (const name of ["__Host-tuckaway-auth-token", "__Host-tuckaway-auth-token.0", "sb-127-auth-token", "xtuckaway-auth-token", "tuckaway-auth-token.01"]) {
      expect(isSessionCookie(name, LOCAL), name).toBe(false);
    }
  });
});

describe("the installed @supabase/ssr", () => {
  // If a library upgrade changes how a long session is split, the chunks
  // could lose the prefix, or the proxy's stripping could miss them.
  it("splits a long session into chunks that all keep the __Host- name", () => {
    const chunks = createChunks(PRODUCTION.name!, "base64-" + "x".repeat(7000));
    expect(chunks.map(({ name }) => name)).toEqual(["__Host-tuckaway-auth-token.0", "__Host-tuckaway-auth-token.1", "__Host-tuckaway-auth-token.2"]);
    for (const { name } of chunks) {
      expect(name.startsWith("__Host-")).toBe(true);
      expect(isSessionCookie(name, PRODUCTION)).toBe(true);
    }
  });
});

describe("the cookie of earlier versions", () => {
  it("is named as supabase-js named it, from the first label of the address", () => {
    expect(legacySessionCookieName("http://127.0.0.1:54321")).toBe("sb-127-auth-token");
    expect(legacySessionCookieName("https://abcdefghijklmnop.supabase.co")).toBe("sb-abcdefghijklmnop-auth-token");
  });
});
