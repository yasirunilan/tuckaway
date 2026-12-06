import { describe, expect, it } from "vitest";

import { backlogNote, formatUsd, noticeText, parseBudgetStatus, pauseAnnouncement, pausedNow, untilText } from "./notice";
import type { BudgetStatus } from "./status";

const NOW = Date.parse("2026-12-06T15:30:00Z");
const MIDNIGHT = "2026-12-07T00:00:00.000Z";
const user: BudgetStatus = { spentUsd: 0.3, ceilingUsd: 0.3, paused: "user", resumesAt: MIDNIGHT };
const credit: BudgetStatus = { spentUsd: 0.02, ceilingUsd: 0.3, paused: "credit", resumesAt: null };
const off: BudgetStatus = { spentUsd: 0, ceilingUsd: 0, paused: "off", resumesAt: null };
const LONDON = { timeZone: "Europe/London", locale: "en-US" };

describe("pausedNow", () => {
  it("is null with no status or no pause", () => {
    expect(pausedNow(null, NOW)).toBeNull();
    expect(pausedNow({ ...user, paused: null, resumesAt: null }, NOW)).toBeNull();
  });

  it("holds until resumesAt, and ends then even with no new reply", () => {
    expect(pausedNow(user, NOW)).toBe("user");
    expect(pausedNow(user, Date.parse(MIDNIGHT) - 1)).toBe("user");
    expect(pausedNow(user, Date.parse(MIDNIGHT))).toBeNull();
    expect(pausedNow({ ...user, resumesAt: null }, NOW)).toBeNull();
  });

  it("is off, or out of credit, whatever the time", () => {
    expect(pausedNow(off, NOW)).toBe("off");
    expect(pausedNow(credit, Date.parse(MIDNIGHT) + 86_400_000)).toBe("credit");
  });
});

describe("formatUsd", () => {
  it.each([
    [0.3, 0.3, "$0.30"],
    [1, 1, "$1.00"],
    [0.32, 0.3, "$0.32"],
    [0.125, 0.3, "$0.13"],
    [0.0049, 0.005, "$0.005"],
    [0.00049, 0.0005, "$0.0005"],
    [0.123456, 0.00001, "$0.1235"],
    [0.305, 0.3, "$0.31"],
  ])("writes %s against a ceiling of %s as %s", (amount, ceiling, text) => {
    expect(formatUsd(amount, ceiling)).toBe(text);
  });
});

describe("untilText", () => {
  it("is the browser's own time, and tomorrow when the time falls on the next day", () => {
    // Midnight UTC is 05:30 in Colombo.
    expect(untilText(MIDNIGHT, NOW, { timeZone: "UTC", locale: "en-US" })).toBe(" until 12:00 AM tomorrow");
    expect(untilText(MIDNIGHT, NOW, { timeZone: "Asia/Colombo", locale: "en-US" })).toBe(" until 5:30 AM tomorrow");
  });

  it("says today when the time falls on the browser's current day", () => {
    // 19:00 in New York on the 6th, seen at 10:30 there.
    expect(untilText(MIDNIGHT, NOW, { timeZone: "America/New_York", locale: "en-US" })).toBe(" until 7:00 PM today");
  });

  it("never says midnight or UTC", () => {
    const text = untilText(MIDNIGHT, NOW, LONDON);
    expect(text).not.toMatch(/midnight|UTC/i);
  });
});

describe("noticeText", () => {
  it("for the user: their own use against their own limit, and the time in the browser", () => {
    expect(noticeText(user, "user", { place: "home" }, NOW, true, LONDON)).toEqual({
      icon: "pause",
      line1: "Reading is paused until 12:00 AM tomorrow",
      line2: "Today's AI use: $0.30 of your $0.30 daily limit. What you save is kept and read after that, with nothing for you to do.",
    });
  });

  it("leaves the time out of the server's render", () => {
    expect(noticeText(user, "user", { place: "home" }, NOW, false).line1).toBe("Reading is paused");
  });

  it("when the AI credit has run out: the owner's words, no amount and no time", () => {
    for (const where of [{ place: "home" as const }, { place: "import" as const, waiting: 5 }]) {
      const text = noticeText(credit, "credit", where, NOW, true, LONDON);
      expect(text).toEqual({ icon: "pause", line1: "Reading is paused: this Tuckaway's AI credit has run out.", line2: "What you save is kept and read once credit is added." });
      expect(JSON.stringify(text)).not.toMatch(/\$|AM|PM|tomorrow|today/);
    }
  });

  it("when off: no time and no amount spent", () => {
    expect(noticeText(off, "off", { place: "home" }, NOW, true)).toEqual({
      icon: "off",
      line1: "Reading is turned off",
      line2: "This Tuckaway's daily AI limit is $0, so new items aren't described. They're kept, and you can find them by their link and your note.",
    });
  });

  it("shows spending past the limit as it is", () => {
    expect(noticeText({ ...user, spentUsd: 0.32 }, "user", { place: "home" }, NOW, false).line2).toContain("$0.32 of your $0.30 daily limit");
  });

  it("on the import page: the waiting count, one or many, and that the screen can be closed", () => {
    expect(noticeText(user, "user", { place: "import", waiting: 292 }, NOW, false).line2).toBe(
      "Today's AI use: $0.30 of your $0.30 daily limit. The 292 waiting are read after that by themselves. You can close this screen.",
    );
    expect(noticeText(user, "user", { place: "import", waiting: 1 }, NOW, false).line2).toBe(
      "Today's AI use: $0.30 of your $0.30 daily limit. The 1 waiting is read after that by itself. You can close this screen.",
    );
    expect(noticeText(off, "off", { place: "import", waiting: 1200 }, NOW, false).line2).toBe("This Tuckaway's daily AI limit is $0, so the 1,200 waiting won't be described. They're in your list.");
    expect(noticeText(off, "off", { place: "import", waiting: 1 }, NOW, false).line2).toBe("This Tuckaway's daily AI limit is $0, so the 1 waiting won't be described. It's in your list.");
  });
});

describe("the import page's other words", () => {
  it("the start page's note", () => {
    expect(backlogNote(292, user, "user", NOW, false)).toBe("292 imported images are waiting. Reading is paused.");
    expect(backlogNote(1, credit, "credit", NOW, true)).toBe("1 imported image is waiting. Reading is paused: this Tuckaway's AI credit has run out.");
    expect(backlogNote(292, off, "off", NOW, true)).toBe("292 imported images are waiting. Reading is turned off.");
  });

  it("the announcement", () => {
    expect(pauseAnnouncement(off, "off", NOW)).toBe("Reading is turned off.");
    expect(pauseAnnouncement(user, "user", NOW)).toMatch(/^Reading paused until .+ (today|tomorrow)\.$/);
    expect(pauseAnnouncement(credit, "credit", NOW)).toBe("Reading is paused: this Tuckaway's AI credit has run out.");
  });
});

describe("parseBudgetStatus", () => {
  it("takes the server's shape", () => {
    expect(parseBudgetStatus(user)).toEqual(user);
    expect(parseBudgetStatus(off)).toEqual(off);
    expect(parseBudgetStatus({ ...user, paused: null, resumesAt: null })).toEqual({ ...user, paused: null, resumesAt: null });
  });

  it.each([
    ["nothing", null],
    ["a string", "paused"],
    ["an unknown pause", { ...user, paused: "maybe" }],
    ["a negative amount", { ...user, spentUsd: -1 }],
    ["an amount as text", { ...user, spentUsd: "0.30" }],
    ["a time that is not one", { ...user, resumesAt: "soon" }],
  ])("refuses %s", (_name, value) => {
    expect(parseBudgetStatus(value)).toBeNull();
  });
});
