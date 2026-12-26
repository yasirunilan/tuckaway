import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { cookieOptions } from "@/lib/supabase/cookie-options";

import { SESSION_ENDED_COOKIE } from "./ended-marker";
import { fromOwnPage, handleSignOut, type SignOutDeps } from "./sign-out";

// Sign out as a route (USE-162): only from the app's own page, never a
// refresh, at most one logout with the session's own token, and every cookie
// of the session deleted with the sign-out marker set.

const KEY = cookieOptions.name!;
const NOW = Date.UTC(2026, 11, 22, 12);
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const stored = (expiresAt: number) => `base64-${part({ access_token: `token-${expiresAt}`, token_type: "bearer", expires_at: expiresAt, refresh_token: "made-up-refresh" })}`;
const LIVE = Math.floor(NOW / 1000) + 600;
const EXPIRED = Math.floor(NOW / 1000) - 600;
const OWN = { "sec-fetch-site": "same-origin", origin: "https://tuckaway.example", host: "tuckaway.example" };

function post(headers: Record<string, string>, cookies: Record<string, string> = {}) {
  const all = new Headers(headers);
  const line = Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join("; ");
  if (line) all.set("cookie", line);
  return new NextRequest("https://tuckaway.example/api/sign-out", { method: "POST", headers: all });
}

function deps() {
  const logout = vi.fn<SignOutDeps["logout"]>(async () => ({ error: null }));
  return { logout, now: () => NOW };
}

/** Each Set-Cookie line by its name. */
function written(response: Response): Map<string, string> {
  return new Map(response.headers.getSetCookie().map((line) => [line.slice(0, line.indexOf("=")), line]));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("who may sign out", () => {
  it.each([
    ["another site", { "sec-fetch-site": "cross-site", origin: "https://evil.example" }],
    ["a sibling site", { "sec-fetch-site": "same-site", origin: "https://other.tuckaway.example" }],
    ["a typed address or bookmark", { "sec-fetch-site": "none" }],
    ["a request without the browser's header", { origin: "https://tuckaway.example" }],
    ["a same-origin claim with another site's Origin", { "sec-fetch-site": "same-origin", origin: "https://evil.example", host: "tuckaway.example" }],
    ["an Origin of null", { "sec-fetch-site": "same-origin", origin: "null", host: "tuckaway.example" }],
  ])("refuses %s, changing nothing", async (_name, headers) => {
    const d = deps();
    const response = await handleSignOut(post(headers, { [KEY]: stored(LIVE) }), d);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "forbidden_origin", message: expect.any(String) });
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(d.logout).not.toHaveBeenCalled();
  });

  it("accepts a post from the app's own page, with or without its Origin", () => {
    expect(fromOwnPage(post(OWN))).toBe(true);
    expect(fromOwnPage(post({ "sec-fetch-site": "same-origin" }))).toBe(true);
  });
});

describe("signing out", () => {
  const session = {
    [`${KEY}.0`]: stored(LIVE).slice(0, 40),
    [`${KEY}.1`]: stored(LIVE).slice(40),
    [`${KEY}-code-verifier`]: "made-up-verifier",
    [`${KEY}-user`]: "made-up-user",
    other: "kept",
  };

  it("with a working token, ends the session on the service with exactly that token, once", async () => {
    const d = deps();
    const response = await handleSignOut(post(OWN, session), d);
    expect(d.logout.mock.calls).toEqual([[`token-${LIVE}`]]);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/sign-in");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("with a token that has run out (busy), asks the service nothing", async () => {
    const d = deps();
    const response = await handleSignOut(post(OWN, { [KEY]: stored(EXPIRED) }), d);
    expect(d.logout).not.toHaveBeenCalled();
    expect(response.status).toBe(303);
    expect([...written(response).keys()].sort()).toEqual([KEY, SESSION_ENDED_COOKIE].sort());
  });

  it("deletes every cookie of the session, keeps the others, and sets the sign-out marker for ten minutes", async () => {
    const response = await handleSignOut(post(OWN, session), deps());
    const lines = written(response);
    for (const name of [`${KEY}.0`, `${KEY}.1`, `${KEY}-code-verifier`, `${KEY}-user`]) {
      expect(lines.get(name), name).toMatch(new RegExp(`^${name.replace(/[.-]/g, "\\$&")}=; Path=/; Max-Age=0; HttpOnly; SameSite=lax$`, "i"));
    }
    expect(lines.has("other")).toBe(false);
    expect(lines.get(SESSION_ENDED_COOKIE)).toMatch(new RegExp(`^${SESSION_ENDED_COOKIE}=out; Path=/; Expires=[^;]+; Max-Age=600; SameSite=lax$`, "i"));
  });

  it("with no session at all, still sets the marker and goes to sign-in", async () => {
    const d = deps();
    const response = await handleSignOut(post(OWN), d);
    expect(d.logout).not.toHaveBeenCalled();
    expect(response.status).toBe(303);
    expect([...written(response).keys()]).toEqual([SESSION_ENDED_COOKIE]);
  });

  it.each([
    ["an error answer", async () => ({ error: { code: "session_not_found", message: `token-${LIVE} is gone` } })],
    ["a thrown error", async () => {
      throw new Error(`network down for token-${LIVE}`);
    }],
  ])("signs this browser out after %s, and logs its kind only", async (_name, logout) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await handleSignOut(post(OWN, { [KEY]: stored(LIVE) }), { logout, now: () => NOW });
    expect(response.status).toBe(303);
    expect(written(response).get(KEY)).toMatch(/Max-Age=0/);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).toMatch(/^Sign-out failed: (session_not_found|unknown)$/);
    expect(JSON.stringify(error.mock.calls)).not.toContain("token-");
  });
});
