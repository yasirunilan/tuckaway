import { act, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkSessionNow, SessionWatch } from "./session-watch";

// What an open page does with the answer about its session (USE-389). When it
// asks is tested in src/lib/auth/session-watch.test.ts.

const steps = vi.hoisted((): string[] => []);
const kept = vi.hoisted(() => ({ emptied: (): void => {} }));
vi.mock("@/lib/share/sign-out", () => ({
  emptyKept: (account: string) => {
    steps.push(`empty ${account}`);
    return new Promise<void>((resolve) => (kept.emptied = resolve));
  },
}));

const OWNER = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  steps.length = 0;
  vi.spyOn(window.location, "reload").mockImplementation(() => void steps.push("reload"));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function askedAnd(response: () => Response) {
  vi.stubGlobal("fetch", async () => response());
  render(createElement(SessionWatch, { owner: OWNER }));
  await act(async () => checkSessionNow());
}

describe("an open page whose session is over", () => {
  it.each(["1", "stopped"])("empties what this phone keeps for its account, then loads again, when the proxy says it was ended (%s)", async (value) => {
    await askedAnd(() => new Response(null, { status: 401, headers: { "x-tuckaway-session-ended": value } }));
    expect(steps).toEqual([`empty ${OWNER}`]);
    await act(async () => kept.emptied());
    expect(steps).toEqual([`empty ${OWNER}`, "reload"]);
  });

  it.each([
    ["it only ran out", 401],
    ["another account is signed in", 409],
  ])("loads again at once, and empties nothing, when %s", async (_what, status) => {
    await askedAnd(() => new Response(null, { status }));
    expect(steps).toEqual(["reload"]);
  });

  it.each([
    ["the session is the same", 204],
    ["Tuckaway is busy", 503],
    ["the server fails", 500],
  ])("does nothing when %s", async (_what, status) => {
    await askedAnd(() => new Response(null, { status }));
    expect(steps).toEqual([]);
  });

  it("does nothing without a connection", async () => {
    await askedAnd(() => {
      throw new TypeError("Failed to fetch");
    });
    expect(steps).toEqual([]);
  });
});
