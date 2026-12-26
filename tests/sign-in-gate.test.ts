import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createClient, isAuthApiError, isAuthRetryableFetchError } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GATE_SETTING, gatedFetch } from "./built/sign-in-gate.mjs";

// The sign-in gate that `pnpm test:built` loads into the built app's server
// to make the sign-in service's refusal there (tests/built/sign-in-gate.mjs,
// USE-162). It must answer as the hosted service does, so the app meets what
// it meets in production, and touch nothing but a session refresh.

const SERVICE = "http://127.0.0.1:54321";
const REFRESH = `${SERVICE}/auth/v1/token?grant_type=refresh_token`;

let folder: string;

const calls = () => (existsSync(path.join(folder, "calls")) ? readFileSync(path.join(folder, "calls"), "utf8").split("\n").filter(Boolean) : []);
const refuse = () => writeFileSync(path.join(folder, "mode"), "refuse");
const open = () => rmSync(path.join(folder, "mode"), { force: true });
const refreshInit = () => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ refresh_token: "made-up-refresh-token" }) });

beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "tuckaway-gate-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("while the gate refuses", () => {
  it("gives the auth library the service's refusal: an AuthApiError 429 over_request_rate_limit that it does not retry, sent nowhere", async () => {
    refuse();
    const inner = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
    const client = createClient(SERVICE, "made-up-publishable-key", {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: gatedFetch(inner, folder) },
    });
    const { data, error } = await client.auth.refreshSession({ refresh_token: "made-up-refresh-token" });
    expect(data.session).toBeNull();
    expect(isAuthApiError(error)).toBe(true);
    expect(error).toMatchObject({ status: 429, code: "over_request_rate_limit", message: "Request rate limit reached" });
    expect(isAuthRetryableFetchError(error)).toBe(false);
    expect(inner).not.toHaveBeenCalled();
    expect(calls()).toEqual(["429"]);
  });

  it("answers a refresh with exactly the service's status, headers and body, however its address is given", async () => {
    refuse();
    const inner = vi.fn<typeof fetch>();
    const gated = gatedFetch(inner, folder);
    for (const reply of [await gated(REFRESH, refreshInit()), await gated(new URL(REFRESH), refreshInit()), await gated(new Request(REFRESH, refreshInit()))]) {
      expect(reply.status).toBe(429);
      expect([...reply.headers]).toEqual([
        ["content-type", "application/json"],
        ["x-sb-error-code", "over_request_rate_limit"],
        ["x-supabase-api-version", "2024-01-01"],
      ]);
      expect(await reply.text()).toBe('{"code":"over_request_rate_limit","message":"Request rate limit reached"}');
    }
    expect(inner).not.toHaveBeenCalled();
    expect(calls()).toEqual(["429", "429", "429"]);
  });

  it("passes every other call on untouched and records none: the PKCE and password grants, a GET of the token address, the user, the database", async () => {
    refuse();
    const answer = new Response(null, { status: 204 });
    const inner = vi.fn<typeof fetch>(async () => answer);
    const gated = gatedFetch(inner, folder);
    const others: [string, RequestInit | undefined][] = [
      [`${SERVICE}/auth/v1/token?grant_type=pkce`, { method: "POST", body: "{}" }],
      [`${SERVICE}/auth/v1/token?grant_type=password`, { method: "POST", body: "{}" }],
      [REFRESH, { method: "GET" }],
      [REFRESH, undefined],
      [`${SERVICE}/auth/v1/user`, { method: "GET" }],
      [`${SERVICE}/rest/v1/rpc/session_state`, { method: "POST", body: "{}" }],
    ];
    for (const [input, init] of others) expect(await gated(input, init)).toBe(answer);
    expect(inner.mock.calls).toEqual(others);
    for (const [index, [input, init]] of others.entries()) {
      expect(inner.mock.calls[index][0]).toBe(input);
      expect(inner.mock.calls[index][1]).toBe(init);
    }
    expect(calls()).toEqual([]);
  });
});

describe("while the gate is open", () => {
  it("passes the refresh on unchanged and records the service's status, reading the mode at each refresh", async () => {
    const answers = [new Response(null, { status: 200 }), new Response(null, { status: 400 })];
    const inner = vi.fn<typeof fetch>().mockResolvedValueOnce(answers[0]).mockResolvedValueOnce(answers[1]);
    const gated = gatedFetch(inner, folder);
    refuse();
    expect((await gated(REFRESH, refreshInit())).status).toBe(429);
    open();
    const first = refreshInit();
    expect(await gated(REFRESH, first)).toBe(answers[0]);
    const second = refreshInit();
    expect(await gated(REFRESH, second)).toBe(answers[1]);
    expect(inner).toHaveBeenCalledTimes(2);
    expect(inner.mock.calls[0][0]).toBe(REFRESH);
    expect(inner.mock.calls[0][1]).toBe(first);
    expect(inner.mock.calls[1][1]).toBe(second);
    expect(calls()).toEqual(["429", "200", "400"]);
  });
});

describe("while the service is unreachable", () => {
  it("fails a refresh as a fetch that can't connect does, which the auth library retries, and sends it nowhere", async () => {
    writeFileSync(path.join(folder, "mode"), "unreachable");
    const inner = vi.fn<typeof fetch>();
    const gated = gatedFetch(inner, folder);
    await expect(gated(REFRESH, refreshInit())).rejects.toThrow(new TypeError("fetch failed"));
    expect(inner).not.toHaveBeenCalled();
    expect(calls()).toEqual(["unreachable"]);
  });
});

describe("while the gate plays the hosted allowance (USE-225)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("passes 30 refreshes on at once, then one every 2 seconds, refusing the rest as the service does, and starts full under a new name", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-26T00:00:00Z"), toFake: ["Date"] });
    const inner = vi.fn<typeof fetch>(async () => new Response(null, { status: 400 }));
    const gated = gatedFetch(inner, folder);
    writeFileSync(path.join(folder, "mode"), "bucket first");
    const statuses = async (count: number) => {
      const seen: number[] = [];
      for (let i = 0; i < count; i += 1) seen.push((await gated(REFRESH, refreshInit())).status);
      return seen;
    };
    expect(await statuses(32)).toEqual([...Array(30).fill(400), 429, 429]);
    vi.advanceTimersByTime(1999);
    expect(await statuses(1)).toEqual([429]);
    vi.advanceTimersByTime(1);
    expect(await statuses(2)).toEqual([400, 429]);
    vi.advanceTimersByTime(60_000);
    expect(await statuses(31)).toEqual([...Array(30).fill(400), 429]);
    writeFileSync(path.join(folder, "mode"), "bucket second");
    expect(await statuses(30)).toEqual(Array(30).fill(400));
    expect(inner).toHaveBeenCalledTimes(91);
    expect(calls().filter((line) => line === "429")).toHaveLength(5);
  });
});

describe("counting the calls the refresh guard must not cause (USE-225)", () => {
  const others = () => (existsSync(path.join(folder, "others")) ? readFileSync(path.join(folder, "others"), "utf8").split("\n").filter(Boolean) : []);

  it("records each /user, /logout and key set call by name alone, and passes them on untouched", async () => {
    const answer = new Response(null, { status: 204 });
    const inner = vi.fn<typeof fetch>(async () => answer);
    const gated = gatedFetch(inner, folder);
    const sent: [Parameters<typeof fetch>[0], RequestInit | undefined][] = [
      [`${SERVICE}/auth/v1/user`, { method: "GET" }],
      [new URL(`${SERVICE}/auth/v1/logout?scope=local`), { method: "POST" }],
      [new Request(`${SERVICE}/auth/v1/.well-known/jwks.json`), undefined],
      [`${SERVICE}/auth/v1/token?grant_type=password`, { method: "POST", body: "{}" }],
      [`${SERVICE}/rest/v1/rpc/session_state`, { method: "POST", body: "{}" }],
    ];
    for (const [input, init] of sent) expect(await gated(input, init)).toBe(answer);
    expect(inner.mock.calls).toEqual(sent);
    expect(others()).toEqual(["user", "logout", "keys"]);
    expect(calls()).toEqual([]);
  });
});

describe("installing itself", () => {
  const original = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = original;
    vi.unstubAllEnvs();
  });

  it("leaves fetch untouched without the setting, and with it wraps fetch and says it loaded", async () => {
    vi.stubEnv(GATE_SETTING, undefined);
    vi.resetModules();
    await import("./built/sign-in-gate.mjs");
    expect(globalThis.fetch).toBe(original);
    expect(existsSync(path.join(folder, "loaded"))).toBe(false);

    vi.stubEnv(GATE_SETTING, folder);
    vi.resetModules();
    await import("./built/sign-in-gate.mjs");
    expect(globalThis.fetch).not.toBe(original);
    expect(existsSync(path.join(folder, "loaded"))).toBe(true);
  });
});
