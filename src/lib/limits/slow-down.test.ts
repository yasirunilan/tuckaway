import { describe, expect, it } from "vitest";

import {
  dayText,
  exportCountingText,
  exportStoppedView,
  itemDataText,
  MINUTE_TEXT,
  parseSlowDown,
  pictureText,
  readSlowDown,
  rowSlowDownText,
  searchSlowDownView,
  shareSlowDownView,
  sheetSlowDownText,
  type SlowDown,
} from "./slow-down";
import { limitEnd } from "./words";

// The words are docs/DESIGN.md's, "Limits", section 7, word for word.

const AT = Date.parse("2026-12-09T20:00:00.000Z");
// An hour east of UTC, so the reset at UTC midnight is the design's "01:00 tomorrow", written as en-US writes it.
const UTC = { timeZone: "Europe/Paris", locale: "en-US" };
const body = (retryAfter?: unknown) => ({ error: "slow_down", message: "m", retryAfter });

describe("reading a refusal (USE-116)", () => {
  it("takes the wait from Retry-After, else the body, else a minute", () => {
    expect(parseSlowDown(429, "30", body(99), AT)).toEqual({ retryAfter: 30, resetsAt: "2026-12-09T20:00:30.000Z", forTheDay: false, at: AT });
    expect(parseSlowDown(429, null, body(90), AT)).toMatchObject({ retryAfter: 90, forTheDay: true });
    expect(parseSlowDown(429, "soon", body("x"), AT)).toMatchObject({ retryAfter: 60, forTheDay: false });
  });

  it("is a minute up to 60 seconds and the day past it", () => {
    expect(parseSlowDown(429, "60", body(), AT)?.forTheDay).toBe(false);
    expect(parseSlowDown(429, "61", body(), AT)?.forTheDay).toBe(true);
  });

  it("is nothing but a 429 whose body says slow_down", () => {
    expect(parseSlowDown(200, "30", body(), AT)).toBeNull();
    expect(parseSlowDown(429, "30", { error: "daily_limit" }, AT)).toBeNull();
    expect(parseSlowDown(429, "30", null, AT)).toBeNull();
  });

  it("reads a response from a copy, so the body can still be read", async () => {
    const response = Response.json(body(12), { status: 429, headers: { "retry-after": "12" } });
    expect(await readSlowDown(response, AT)).toMatchObject({ retryAfter: 12 });
    expect(await response.json()).toMatchObject({ error: "slow_down" });
    expect(await readSlowDown(new Response("too many", { status: 429 }), AT)).toBeNull();
  });
});

const minute: SlowDown = { retryAfter: 30, resetsAt: "2026-12-09T20:00:30.000Z", forTheDay: false, at: AT };
const day: SlowDown = { retryAfter: 14_400, resetsAt: "2026-12-10T00:00:00.000Z", forTheDay: true, at: AT };

describe("the words", () => {
  it("for one minute and for the day", () => {
    expect(MINUTE_TEXT).toBe("Too many requests at once. Wait a minute, then try again.");
    expect(dayText("searching", day, UTC)).toBe("You've reached today's limit for searching. It works again from 1:00 AM tomorrow.");
    // West of UTC the same moment is still today.
    expect(dayText("searching", day, { timeZone: "America/New_York", locale: "en-US" })).toBe("You've reached today's limit for searching. It works again from 7:00 PM today.");
    expect(itemDataText(minute, UTC)).toBe(MINUTE_TEXT);
    expect(itemDataText(day, UTC)).toBe("You've reached today's limit for loading items. It works again from 1:00 AM tomorrow.");
  });

  it("for search", () => {
    expect(searchSlowDownView(minute, UTC)).toEqual({ heading: "Too many searches", paragraph: "Wait a minute, then try again.", retry: true });
    expect(searchSlowDownView(day, UTC)).toEqual({ heading: "Too many searches today", paragraph: "Search works again from 1:00 AM tomorrow.", retry: false });
  });

  it("for the add sheet", () => {
    expect(sheetSlowDownText(minute, UTC)).toEqual({ icon: "error", text: "Couldn't save: too many requests at once. Wait a minute, then try again." });
    expect(sheetSlowDownText(day, UTC)).toEqual({ icon: "pause", text: "Couldn't save: too many requests from your account today. You can save again from 1:00 AM tomorrow." });
  });

  // USE-172: the add sheet closes at the tap, so the refusal shows on the
  // row that stays "Not saved": the sheet's words without "Couldn't save:".
  it("for a row on home that isn't saved", () => {
    expect(rowSlowDownText(minute, AT, UTC)).toEqual({ icon: "error", text: "Too many requests at once. Wait a minute, then try again." });
    expect(rowSlowDownText(day, AT, UTC)).toEqual({ icon: "pause", text: "Too many requests from your account today. You can save again from 1:00 AM tomorrow." });
    // Still shown after midnight, it says today.
    expect(rowSlowDownText(day, Date.parse(day.resetsAt) - 1000, UTC).text).toBe("Too many requests from your account today. You can save again from 1:00 AM today.");
  });

  it("for the share page", () => {
    expect(shareSlowDownView(day, UTC)).toEqual({ heading: "This wasn't saved", paragraph: "Tuckaway has had too many requests from your account today. Share it again from 1:00 AM tomorrow." });
  });

  it("for the export", () => {
    expect(exportCountingText(minute, UTC)).toEqual({ text: "Couldn't count what you've saved. Too many requests at once. Wait a minute, then try again.", retry: true });
    expect(exportCountingText(day, UTC)).toEqual({ text: "Couldn't count what you've saved. You've reached today's limit for exporting. It works again from 1:00 AM tomorrow.", retry: false });
    expect(exportStoppedView(2, day, UTC)).toEqual({
      heading: "Export stopped for today",
      paragraph: "Parts 1 and 2 are saved. You've reached today's limit for exporting. Start the export again from 1:00 AM tomorrow; it begins from part 1.",
      alert: "Export stopped. Parts 1 and 2 are saved.",
    });
    expect(exportStoppedView(0, day, UTC)).toEqual({
      heading: "Export stopped for today",
      paragraph: "Nothing was saved. You've reached today's limit for exporting. Start the export again from 1:00 AM tomorrow.",
      alert: "Export stopped. Nothing was saved.",
    });
  });

  // USE-130 fix round 1: the image limit names images, not items or exporting.
  it("for the image limit", () => {
    expect(pictureText(minute, UTC)).toBe(MINUTE_TEXT);
    expect(pictureText(day, UTC)).toBe("You've reached today's limit for loading images. It works again from 1:00 AM tomorrow.");
    expect(exportStoppedView(2, day, UTC, "images")).toEqual({
      heading: "Export stopped for today",
      paragraph: "Parts 1 and 2 are saved. You've reached today's limit for images. Start the export again from 1:00 AM tomorrow; it begins from part 1.",
      alert: "Export stopped. Parts 1 and 2 are saved.",
    });
    expect(exportStoppedView(0, day, UTC, "images").paragraph).toBe("Nothing was saved. You've reached today's limit for images. Start the export again from 1:00 AM tomorrow.");
  });

  it("for the import's end state", () => {
    const stop = { outcome: "slow_down", resetsAt: day.resetsAt } as const;
    expect(limitEnd(stop, { saved: 143, total: 400, left: 257 }, AT, UTC)).toEqual({
      kind: "daily",
      status: "Done for today",
      heading: "143 of 400 imported",
      paragraph:
        "Tuckaway has had too many requests from your account today, so the other 257 weren't imported. They can be imported from 1:00 AM tomorrow: open Import and choose the same images. The ones already saved are skipped.",
      announcement: "Import done for today. 143 of 400 imported.",
    });
    expect(limitEnd(stop, { saved: 3, total: 4, left: 1 }, AT, UTC).paragraph).toBe(
      "Tuckaway has had too many requests from your account today, so the other 1 wasn't imported. It can be imported from 1:00 AM tomorrow: open Import and choose the same images. The ones already saved are skipped.",
    );
    expect(limitEnd(stop, { saved: 0, total: 400, left: 400 }, AT, UTC)).toMatchObject({
      heading: "Nothing was imported",
      paragraph: "Tuckaway has had too many requests from your account today, so the 400 images weren't imported. They can be imported from 1:00 AM tomorrow: open Import and choose the same images.",
    });
  });
});
