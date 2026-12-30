import { describe, expect, it } from "vitest";

import type { CallFailure } from "@/lib/tokens/call";
import type { TokenSummary } from "@/lib/tokens/types";

import type { SignOutEverywhereResult } from "./actions";
import { activeTokenCount, PROBLEM_TEXT, runSignOutEverywhere, SIGNED_OUT_TEXT, tokenLine, type RunDeps } from "./sign-out-everywhere";

// What pressing "Sign out everywhere" leads to, for each answer. The steps
// are recorded in order: on `ok` the marker comes before the clears, and all
// before the page leaves; on anything else nothing is cleared.

function deps(answer: SignOutEverywhereResult | Error, check: CallFailure = "failed") {
  const steps: string[] = [];
  const run: RunDeps = {
    call: async () => {
      steps.push("call");
      if (answer instanceof Error) throw answer;
      return answer;
    },
    check: async () => {
      steps.push("check");
      return check;
    },
    markSignedOut: (now) => steps.push(`mark ${now}`),
    clearImportRecords: async () => {
      steps.push("clear");
    },
    emptyKept: async () => {
      steps.push("empty");
    },
    leave: (path) => steps.push(`leave ${path}`),
    now: () => 1234,
  };
  return { run, steps };
}

describe("runSignOutEverywhere", () => {
  it("on ok: marks, clears this device's import records and what it keeps for the account, then loads sign-in with the done line", async () => {
    const { run, steps } = deps({ ok: true });
    expect(await runSignOutEverywhere(run)).toBe("left");
    expect(steps).toEqual(["call", "mark 1234", "clear", "empty", "leave /sign-in?signed_out=everywhere"]);
  });

  it.each([
    ["signed_out", "signed_out"],
    ["account_changed", "account_changed"],
    ["forbidden", "server_error"],
    ["failed", "server_error"],
  ] as const)("on %s: stays, clears nothing, and never shows the done line", async (error, outcome) => {
    const { run, steps } = deps({ ok: false, error });
    expect(await runSignOutEverywhere(run)).toBe(outcome);
    expect(steps).toEqual(["call"]);
  });

  it("on no usable answer: asks the session check once; still signed in means nothing changed", async () => {
    const { run, steps } = deps(new TypeError("Failed to fetch"), "failed");
    expect(await runSignOutEverywhere(run)).toBe("offline");
    expect(steps).toEqual(["call", "check"]);
  });

  it("on no usable answer when the request did go through: loads sign-in without the done line, and clears nothing itself", async () => {
    // The proxy that answered the check set the ended marker; the sign-in page clears the records.
    const { run, steps } = deps(new TypeError("Failed to fetch"), "signed_out");
    expect(await runSignOutEverywhere(run)).toBe("left");
    expect(steps).toEqual(["call", "check", "leave /sign-in"]);
  });

  it("on no usable answer from a tab now signed in as someone else: the out-of-date notice", async () => {
    const { run, steps } = deps(new TypeError("Failed to fetch"), "account_changed");
    expect(await runSignOutEverywhere(run)).toBe("account_changed");
    expect(steps).toEqual(["call", "check"]);
  });

  // USE-226: the proxy's busy answer to the action, as Next.js's action client rejects with it.
  it("on the busy answer: says busy without asking the session check, and clears nothing", async () => {
    const { run, steps } = deps(new Error("session_busy"), "signed_out");
    expect(await runSignOutEverywhere(run)).toBe("session_busy");
    expect(steps).toEqual(["call"]);
  });

  it("on another failure whose session check meets busy: says busy, and on a plain 503 says nothing changed as before", async () => {
    const busy = deps(new Error("An unexpected response was received from the server."), "session_busy");
    expect(await runSignOutEverywhere(busy.run)).toBe("session_busy");
    expect(busy.steps).toEqual(["call", "check"]);
    const plain = deps(new Error("An unexpected response was received from the server."), "failed");
    expect(await runSignOutEverywhere(plain.run)).toBe("offline");
  });
});

describe("the confirmation's words", () => {
  const token = (n: number, revokedAt: string | null): TokenSummary => ({ id: String(n), label: `device ${n}`, createdAt: "2026-12-01T00:00:00Z", lastUsedAt: null, revokedAt });

  it("counts live tokens only, from the list the page holds", () => {
    expect(activeTokenCount([token(1, null), token(2, "2026-12-02T00:00:00Z"), token(3, null)])).toBe(2);
    expect(activeTokenCount([])).toBe(0);
    expect(activeTokenCount(null)).toBeNull();
  });

  it("says how many tokens keep working, and offers the list unless there are none", () => {
    expect(tokenLine(3)).toEqual({ text: "Your 3 active capture tokens keep working. Revoke any you don't recognize.", link: true });
    expect(tokenLine(1)).toEqual({ text: "Your 1 active capture token keeps working. Revoke it if you don't recognize it.", link: true });
    expect(tokenLine(0)).toEqual({ text: "You have no active capture tokens.", link: false });
    expect(tokenLine(null)).toEqual({ text: "Capture tokens keep working. Revoke any you don't recognize.", link: true });
  });

  it("says nothing changed in every failure", () => {
    for (const text of Object.values(PROBLEM_TEXT)) expect(text).toContain("Nothing changed: you're still signed in on every device.");
    expect(SIGNED_OUT_TEXT).toContain("no other device was signed out");
  });
});
