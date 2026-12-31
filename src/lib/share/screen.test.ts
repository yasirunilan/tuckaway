import { describe, expect, it } from "vitest";

import { causeOfOutcome, causeOfRefusal, failView, type FailCause, limitIn } from "./screen";

// The words are docs/DESIGN.md's "States" table, word for word.

describe("the not-saved states", () => {
  it.each<[FailCause, string, string, boolean, "home" | "sign_in" | "reload", boolean]>([
    ["offline", "This wasn't saved", "Your phone is offline. Connect to the internet, then tap Try again.", true, "home", true],
    ["no_answer", "This wasn't saved", "Tuckaway couldn't be reached. Check your connection and try again.", true, "home", true],
    ["server", "This wasn't saved", "Something went wrong on our side. Try again.", true, "home", true],
    ["refused", "This wasn't saved", "Tuckaway couldn't save it just now. Try again.", true, "home", true],
    ["rejected", "This can't be saved", "Tuckaway refused it, and trying again won't help.", false, "home", true],
    [
      "too_large",
      "This image is too large",
      "Nothing was saved. Images can be up to 4 MB after they are made smaller, and this one can't be made small enough on this phone.",
      false,
      "home",
      true,
    ],
    ["too_long", "This is too long to save", "Nothing was saved. A note can be up to 10,000 characters and a link up to 2,048.", false, "home", true],
    ["unsupported_type", "This can't be saved", "Tuckaway saves links, text and images in JPEG, PNG or WebP. What was shared is none of these, so nothing was saved.", false, "home", false],
    ["several_files", "One image at a time", "Nothing was saved. Share each image on its own.", false, "home", true],
    ["empty", "Nothing to save", "The other app didn't send anything Tuckaway can save. Try sharing it again.", false, "home", false],
    ["signed_out", "This wasn't saved", "You've been signed out. Sign in again, then check it before saving.", false, "sign_in", true],
    ["account_changed", "This wasn't saved", "You're signed in to a different account now. Reload, then check it before saving.", false, "reload", false],
    ["expired", "Nothing to save", "This share has expired or was already handled. If you still want it, share it again from the other app.", false, "home", false],
    ["missed", "This wasn't saved", "Tuckaway wasn't ready to receive it. Open Tuckaway once from your home screen, then share it again.", false, "home", false],
  ])("%s, with the share still held", (cause, heading, paragraph, retry, action, showShared) => {
    expect(failView(cause, true)).toEqual({ icon: cause === "signed_out" ? "padlock" : "error", heading, paragraph, retry, action, showShared });
  });

  it.each<FailCause>(["offline", "no_answer", "server", "refused"])("%s, with the share gone from the phone: no Try again, and its last sentence says to share again", (cause) => {
    const view = failView(cause, false);
    expect(view.retry).toBe(false);
    expect(view.paragraph).toMatch(/ Share it again from the other app\.$/);
    expect(view.paragraph).not.toMatch(/try again/i);
  });
});

describe("naming the cause", () => {
  it("of each save outcome", () => {
    expect(causeOfOutcome("failed")).toBe("no_answer");
    for (const outcome of ["server", "refused", "rejected", "signed_out", "account_changed"] as const) expect(causeOfOutcome(outcome)).toBe(outcome);
  });

  it("of each refusal", () => {
    expect(causeOfRefusal("unreadable")).toBe("empty");
    for (const reason of ["several_files", "too_large", "unsupported_type", "too_long", "empty"] as const) expect(causeOfRefusal(reason)).toBe(reason);
  });
});

// What the share worker tells of a kept share that a limit ended (USE-404).
describe("the limit in the worker's news", () => {
  const NOW = Date.parse("2026-12-30T10:00:00Z");

  it("is read as the server's own reply is", () => {
    expect(limitIn({ error: "item_limit", limit: 500 }, NOW)).toEqual({ outcome: "item_limit", limit: 500 });
    expect(limitIn({ error: "daily_limit", limit: 50, resetsAt: "2026-12-31T00:00:00.000Z" }, NOW)).toEqual({ outcome: "daily_limit", limit: 50, resetsAt: "2026-12-31T00:00:00.000Z" });
    expect(limitIn({ error: "slow_down", retryAfter: 50_400 }, NOW)).toEqual({
      outcome: "slow_down",
      slowDown: { retryAfter: 50_400, resetsAt: "2026-12-31T00:00:00.000Z", forTheDay: true, at: NOW },
    });
  });

  it.each([undefined, null, "item_limit", {}, { error: "made-up", limit: 5 }, []])("is none in %j", (refusal) => {
    expect(limitIn(refusal, NOW)).toBeNull();
  });
});
