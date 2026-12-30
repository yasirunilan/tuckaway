import { describe, expect, it } from "vitest";

import { midSentence, relativeTime, whenInSentence } from "./time";

const NOW = Date.parse("2026-12-05T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("relativeTime", () => {
  it.each([
    [0, "Just now"],
    [59_000, "Just now"],
    [MINUTE, "1 minute ago"],
    [5 * MINUTE, "5 minutes ago"],
    [59 * MINUTE, "59 minutes ago"],
    [HOUR, "1 hour ago"],
    [2 * HOUR + 59 * MINUTE, "2 hours ago"],
    [23 * HOUR, "23 hours ago"],
    [DAY, "Yesterday"],
    [2 * DAY - 1, "Yesterday"],
    [2 * DAY, "2 days ago"],
    [3 * DAY, "3 days ago"],
    [7 * DAY - 1, "6 days ago"],
    [23 * DAY, "12 Nov"],
    [95 * DAY, "1 Sep"],
  ])("%i ms ago reads as %s", (passed, text) => {
    expect(relativeTime(ago(passed), NOW, "UTC")).toBe(text);
  });

  it("adds the year for an earlier year", () => {
    expect(relativeTime("2025-11-12T10:00:00Z", NOW, "UTC")).toBe("12 Nov 2025");
  });

  it("uses the given time zone for the date", () => {
    expect(relativeTime("2026-11-12T23:30:00Z", NOW, "UTC")).toBe("12 Nov");
    expect(relativeTime("2026-11-12T23:30:00Z", NOW, "Asia/Colombo")).toBe("13 Nov");
  });

  it("reads the database's own timestamp form", () => {
    expect(relativeTime("2026-12-05T11:54:59.123456+00:00", NOW, "UTC")).toBe("5 minutes ago");
  });

  it("treats a time ahead of the device clock as just now", () => {
    expect(relativeTime(ago(-5 * MINUTE), NOW, "UTC")).toBe("Just now");
  });

  it("gives nothing for a value that is not a time", () => {
    expect(relativeTime("<script>", NOW, "UTC")).toBe("");
  });
});

describe("whenInSentence", () => {
  it.each([
    [0, "just now"],
    [MINUTE, "1 minute ago"],
    [2 * HOUR, "2 hours ago"],
    [DAY, "yesterday"],
    [3 * DAY, "3 days ago"],
    [7 * DAY - 1, "6 days ago"],
    [23 * DAY, "on 12 Nov"],
  ])("%i ms ago reads as A link shared %s", (passed, text) => {
    expect(whenInSentence(ago(passed), NOW, "UTC")).toBe(text);
  });

  it("has the year of another year, and the given time zone's day", () => {
    expect(whenInSentence("2025-11-12T10:00:00Z", NOW, "UTC")).toBe("on 12 Nov 2025");
    expect(whenInSentence("2026-11-12T23:30:00Z", NOW, "Asia/Colombo")).toBe("on 13 Nov");
  });
});

describe("midSentence", () => {
  it.each([
    [0, "just now"],
    [5 * MINUTE, "5 minutes ago"],
    [HOUR, "1 hour ago"],
    [DAY, "yesterday"],
    [3 * DAY, "3 days ago"],
    [23 * DAY, "12 Nov"],
  ])("%i ms ago reads as Saved %s", (passed, text) => {
    expect(midSentence(relativeTime(ago(passed), NOW, "UTC"))).toBe(text);
  });

  it("keeps the month's capital and the year", () => {
    expect(midSentence(relativeTime("2025-11-12T10:00:00Z", NOW, "UTC"))).toBe("12 Nov 2025");
  });

  it("gives nothing for nothing", () => {
    expect(midSentence("")).toBe("");
  });
});
