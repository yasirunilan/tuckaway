import { describe, expect, it } from "vitest";

import { readSessionBusy, SESSION_BUSY, sessionBusyActionResponse, sessionBusyResponse } from "./session-busy";

// USE-162: the busy answer, and how the browser tells it apart from a plain
// 503 (still "the server failed") and from `slow_down` (a 429).

describe("the busy answers", () => {
  it("is 503 session_busy for an endpoint, with a minute's Retry-After and no-store", async () => {
    const response = sessionBusyResponse();
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-tuckaway-busy")).toBe("1");
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await response.json()).toEqual({ error: SESSION_BUSY, message: "Tuckaway is busy. Try again after the number of seconds in Retry-After." });
  });

  it("is exactly text/plain for a server action, with the code as its body", async () => {
    const response = sessionBusyActionResponse();
    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toBe("text/plain");
    expect(response.headers.get("retry-after")).toBe("60");
    expect(response.headers.get("x-tuckaway-busy")).toBe("1");
    expect(await response.text()).toBe("session_busy");
  });
});

describe("readSessionBusy", () => {
  it("reads the busy answer, and leaves its body to be read again", async () => {
    const response = sessionBusyResponse();
    expect(await readSessionBusy(response)).toEqual({ retryAfter: 60 });
    expect((await response.json()).error).toBe("session_busy");
  });

  it("takes the wait from Retry-After, else a minute", async () => {
    const busy = (retryAfter?: string) =>
      new Response(JSON.stringify({ error: "session_busy" }), { status: 503, headers: retryAfter === undefined ? {} : { "retry-after": retryAfter } });
    expect(await readSessionBusy(busy("12"))).toEqual({ retryAfter: 12 });
    expect(await readSessionBusy(busy("0"))).toEqual({ retryAfter: 1 });
    expect(await readSessionBusy(busy())).toEqual({ retryAfter: 60 });
    expect(await readSessionBusy(busy("soon"))).toEqual({ retryAfter: 60 });
  });

  it.each([
    ["a plain 503", new Response("Service Unavailable", { status: 503 })],
    ["a 503 with another code", Response.json({ error: "server_error" }, { status: 503 })],
    ["slow_down", Response.json({ error: "slow_down", retryAfter: 60 }, { status: 429 })],
    ["session_busy on another status", Response.json({ error: "session_busy" }, { status: 500 })],
    ["a 401", Response.json({ error: "unauthorized" }, { status: 401 })],
  ])("is null for %s", async (_name, response) => {
    expect(await readSessionBusy(response)).toBeNull();
  });
});
