import { describe, expect, it } from "vitest";

import { accountChanged, handleSessionCheck, PAGE_ACCOUNT_HEADER } from "./page-account";
import { checkSession, sessionVerdict, type Fetcher } from "./session-watch";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

const request = (headers: Record<string, string> = {}) => new Request("https://tuckaway.example/api/session", { headers });

describe("accountChanged", () => {
  it("lets a request through that names no account, or the signed-in one", () => {
    expect(accountChanged(request(), USER)).toBeNull();
    expect(accountChanged(request({ [PAGE_ACCOUNT_HEADER]: USER }), USER)).toBeNull();
  });

  it.each([OTHER, `${USER}0`, ` ${USER}x`, "", "null", "*"])("refuses a request that names %j, with one fixed reply", async (named) => {
    const response = accountChanged(request({ [PAGE_ACCOUNT_HEADER]: named }), USER);
    expect(response?.status).toBe(409);
    expect(response?.headers.get("cache-control")).toBe("private, no-store");
    const text = await response!.text();
    expect(JSON.parse(text)).toEqual({ error: "account_changed", message: "This page was loaded for a different account. Load it again." });
    // Neither id is in the reply.
    expect(text).not.toContain(USER);
    expect(text).not.toContain(OTHER);
  });
});

describe("GET /api/session", () => {
  const signedInAs = (id: string | null) => ({ userId: async () => id });

  it("answers 204 with no body when the browser is signed in as the page's account", async () => {
    const response = await handleSessionCheck(request({ [PAGE_ACCOUNT_HEADER]: USER }), signedInAs(USER));
    expect(response.status).toBe(204);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.text()).toBe("");
  });

  it("answers 409 when it is signed in as another account, and names neither", async () => {
    const response = await handleSessionCheck(request({ [PAGE_ACCOUNT_HEADER]: USER }), signedInAs(OTHER));
    expect(response.status).toBe(409);
    const text = await response.text();
    expect(JSON.parse(text).error).toBe("account_changed");
    expect(text).not.toContain(OTHER);
    expect(text).not.toContain(USER);
  });

  it("answers 401 when no one is signed in, whatever account is named", async () => {
    const both: Record<string, string>[] = [{}, { [PAGE_ACCOUNT_HEADER]: USER }];
    for (const headers of both) {
      const response = await handleSessionCheck(request(headers), signedInAs(null));
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "unauthorized", message: "Sign in first." });
    }
  });

  it("does not say who is signed in to a request that names no account", async () => {
    const response = await handleSessionCheck(request(), signedInAs(USER));
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain(USER);
  });

  it("refuses a request the browser marks as coming from another site", async () => {
    const response = await handleSessionCheck(request({ [PAGE_ACCOUNT_HEADER]: USER, "sec-fetch-site": "cross-site" }), signedInAs(USER));
    expect(response.status).toBe(403);
    expect((await handleSessionCheck(request({ [PAGE_ACCOUNT_HEADER]: USER, "sec-fetch-site": "same-origin" }), signedInAs(USER))).status).toBe(204);
  });

  it("answers a fixed 500 when the session cannot be read", async () => {
    const response = await handleSessionCheck(request({ [PAGE_ACCOUNT_HEADER]: USER }), {
      userId: async () => {
        throw new Error("secret detail");
      },
    });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("secret detail");
  });
});

describe("checkSession", () => {
  const answering = (status: number): Fetcher => async () => new Response(status === 204 ? null : "{}", { status });

  it("asks the session endpoint, naming the page's account, and never from a cache", async () => {
    let asked: { url: string; account: string | null; cache: RequestCache | undefined } | null = null;
    const result = await checkSession(async (url, init) => {
      asked = { url, account: new Headers(init.headers).get(PAGE_ACCOUNT_HEADER), cache: init.cache };
      return new Response(null, { status: 204 });
    }, USER);
    expect(result).toBe("same");
    expect(asked).toEqual({ url: "/api/session", account: USER, cache: "no-store" });
  });

  it.each([
    [401, "changed"],
    [409, "changed"],
    // Not enough to throw the page away on: the server still refuses what a stale page sends.
    [500, "unknown"],
    [403, "unknown"],
    [400, "unknown"],
    [200, "unknown"],
  ] as const)("reads a %i as %s", async (status, expected) => {
    expect(await checkSession(answering(status), USER)).toBe(expected);
  });

  it("does not know when no answer arrives", async () => {
    const offline: Fetcher = async () => {
      throw new TypeError("Failed to fetch");
    };
    expect(await checkSession(offline, USER)).toBe("unknown");
  });
});

// The export's Save and an import's "Resume" (USE-149) tell signed out and another account apart.
describe("sessionVerdict", () => {
  const answering = (status: number): Fetcher => async () => new Response(status === 204 ? null : "{}", { status });

  it("asks the session endpoint, naming the page's account, and never from a cache", async () => {
    let asked: { url: string; method: string | undefined; account: string | null; cache: RequestCache | undefined } | null = null;
    const result = await sessionVerdict(async (url, init) => {
      asked = { url, method: init.method, account: new Headers(init.headers).get(PAGE_ACCOUNT_HEADER), cache: init.cache };
      return new Response(null, { status: 204 });
    }, USER);
    expect(result).toBe("same");
    expect(asked).toEqual({ url: "/api/session", method: "GET", account: USER, cache: "no-store" });
  });

  it.each([
    [401, "signed_out"],
    [409, "account_changed"],
    [500, "unknown"],
    [403, "unknown"],
    [200, "unknown"],
  ] as const)("reads a %i as %s", async (status, expected) => {
    expect(await sessionVerdict(answering(status), USER)).toBe(expected);
  });

  it("does not know when no answer arrives", async () => {
    expect(await sessionVerdict(async () => Promise.reject(new TypeError("Failed to fetch")), USER)).toBe("unknown");
  });
});
