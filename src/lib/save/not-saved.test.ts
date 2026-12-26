import { describe, expect, it } from "vitest";

import { BUSY_MORE_TEXT } from "@/lib/auth/busy-words";
import { failView } from "@/lib/share/screen";

import { notSavedAnnouncement, notSavedView } from "./not-saved";

// docs/DESIGN.md, "Saving feels instant (USE-172)", section 6, word for word,
// in a time zone an hour east of UTC, so the reset at UTC midnight is the
// design's "1:00 tomorrow".

const ZONE = { timeZone: "Europe/Paris", locale: "en-US" };
const NOW = Date.parse("2026-12-09T15:00:00Z");
const RESETS = "2026-12-10T00:00:00.000Z";
const AFTER = Date.parse(RESETS);
const minute = { retryAfter: 30, resetsAt: "2026-12-09T15:00:30.000Z", forTheDay: false, at: NOW };
const day = { retryAfter: 32_400, resetsAt: RESETS, forTheDay: true, at: NOW };

describe("a row that isn't saved", () => {
  it.each([
    ["failed", "no_answer"],
    ["server", "server"],
    ["refused", "refused"],
    ["rejected", "rejected"],
  ] as const)("gives %s the share page's words, with the error icon", (error, cause) => {
    const view = notSavedView(error, NOW, ZONE);
    expect(view.reason).toBe(failView(cause, true).paragraph);
    expect(view.icon).toBe("error");
  });

  it("words each cause as the design does, and offers Try again only where another try could work", () => {
    const views = {
      failed: notSavedView("failed", NOW, ZONE),
      server: notSavedView("server", NOW, ZONE),
      refused: notSavedView("refused", NOW, ZONE),
      rejected: notSavedView("rejected", NOW, ZONE),
      minute: notSavedView({ outcome: "slow_down", slowDown: minute }, NOW, ZONE),
      day: notSavedView({ outcome: "slow_down", slowDown: day }, NOW, ZONE),
      daily: notSavedView({ outcome: "daily_limit", limit: 50, resetsAt: RESETS }, NOW, ZONE),
      items: notSavedView({ outcome: "item_limit", limit: 500 }, NOW, ZONE),
      space: notSavedView({ outcome: "storage_full", limitBytes: 25 * 1_048_576 }, NOW, ZONE),
    };
    expect(views).toEqual({
      failed: { icon: "error", reason: "Tuckaway couldn't be reached. Check your connection and try again.", retry: true },
      server: { icon: "error", reason: "Something went wrong on our side. Try again.", retry: true },
      refused: { icon: "error", reason: "Tuckaway couldn't save it just now. Try again.", retry: true },
      rejected: { icon: "error", reason: "Tuckaway refused it, and trying again won't help.", retry: false },
      minute: { icon: "error", reason: "Too many requests at once. Wait a minute, then try again.", retry: true },
      day: { icon: "pause", reason: "Too many requests from your account today. You can save again from 1:00 AM tomorrow.", retry: false },
      daily: { icon: "pause", reason: "You've reached the daily limit of 50 new items. You can save again from 1:00 AM tomorrow.", retry: false },
      items: { icon: "info", reason: "Your library has reached its limit of 500 items. Delete items you don't need to make room.", retry: true },
      space: { icon: "info", reason: "There isn't enough space left for images (25 MB). Delete images you don't need to make room.", retry: true },
    });
  });

  it("offers Try again for a day's wait once its time has come, and not a moment before", () => {
    const daily = { outcome: "daily_limit", limit: 50, resetsAt: RESETS } as const;
    expect(notSavedView(daily, AFTER - 1, ZONE).retry).toBe(false);
    expect(notSavedView(daily, AFTER, ZONE).retry).toBe(true);
    expect(notSavedView({ outcome: "slow_down", slowDown: day }, AFTER - 1, ZONE).retry).toBe(false);
    expect(notSavedView({ outcome: "slow_down", slowDown: day }, AFTER, ZONE).retry).toBe(true);
    // An import's cap never reaches home; if it did, it would wait the same way, without a number.
    expect(notSavedView({ outcome: "import_cap", limit: 40, resetsAt: RESETS }, NOW, ZONE)).toEqual({
      icon: "pause",
      reason: "You've reached the daily limit of new items. You can save again from 1:00 AM tomorrow.",
      retry: false,
    });
  });

  // USE-162's busy answer reaches a row since the sheet closes at the tap
  // (the product owner's ruling 3295980c on USE-172): B6's sentences.
  it("words busy with B6's sentences and the clock in pending, never a limit's words, and offers Try again", () => {
    const view = notSavedView({ outcome: "session_busy", retryAfter: 60 }, NOW, ZONE);
    expect(view).toEqual({ icon: "clock", reason: "Tuckaway is busy right now. Wait a minute, then try again.", retry: true });
    expect(view.reason).toBe(BUSY_MORE_TEXT);
    expect(notSavedAnnouncement({ outcome: "session_busy", retryAfter: 60 }, NOW, ZONE)).toBe("Not saved. Tuckaway is busy right now. Wait a minute, then try again.");
  });

  it("is announced as Not saved, then the reason", () => {
    expect(notSavedAnnouncement("server", NOW, ZONE)).toBe("Not saved. Something went wrong on our side. Try again.");
    expect(notSavedAnnouncement({ outcome: "daily_limit", limit: 50, resetsAt: RESETS }, NOW, ZONE)).toBe(
      "Not saved. You've reached the daily limit of 50 new items. You can save again from 1:00 AM tomorrow.",
    );
  });
});
