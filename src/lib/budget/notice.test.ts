import { describe, expect, it } from "vitest";

import { aboutDays, backlogNote, estimateDays, formatSpend, formatUsd, noticeText, parseBudgetStatus, pauseAnnouncement, pausedNow, readingEstimate, rowEstimate, startNote, untilText } from "./notice";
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

// USE-80: spend rounds down, the ceiling still half up.
describe("formatSpend", () => {
  // `reached`: whether the ceiling is reached, which the server decides exactly.
  it.each([
    [0.3, 0.3, true, "$0.30"],
    [1, 1, true, "$1.00"],
    [0, 0.3, false, "$0.00"],
    [0.32, 0.3, true, "$0.32"],
    [0.125, 0.3, false, "$0.12"],
    [0.2999, 0.3, false, "$0.29"],
    [0.29996, 0.3, false, "$0.29"],
    [0.2399, 0.3, false, "$0.23"],
    [0.0049, 0.005, false, "$0.004"],
    [0.00049, 0.0005, false, "$0.0004"],
    [0.123456, 0.00001, true, "$0.1234"],
    [0.305, 0.3, true, "$0.30"],
    // Numbers that floating point arithmetic would push under a cent.
    [0.29, 0.3, false, "$0.29"],
    [0.57, 0.3, true, "$0.57"],
    [1.1, 1, true, "$1.10"],
    [999.99, 1000, false, "$999.99"],
    [1000, 1000, true, "$1000.00"],
    [1e-7, 0.0005, false, "$0.0000"],
    // A ceiling of more than four places is shown rounded. Under it, spend
    // stays one step under what is shown (QA's finding 1 on 7886b08).
    [0.3, 0.30004, false, "$0.2999"],
    [0.3, 0.30004, true, "$0.3000"],
    [0.3, 0.30005, false, "$0.3000"],
    [999.9999, 999.99999, false, "$999.9999"],
    [999.99993, 999.99994, false, "$999.9998"],
    // Finding 3, the ceiling's own formatting: under $0.00005 it shows as $0.0000, and nothing is under that.
    [0, 0.00004, false, "$0.0000"],
  ])("writes %s against a ceiling of %s (reached: %s) as %s", (amount, ceiling, reached, text) => {
    expect(formatSpend(amount, ceiling, reached)).toBe(text);
  });

  it("never shows the ceiling's amount for any spend under it", () => {
    for (let tenThousandths = 0; tenThousandths < 3000; tenThousandths++) {
      expect(formatSpend(tenThousandths / 10_000, 0.3, false)).not.toBe("$0.30");
    }
    expect(formatSpend(3000 / 10_000, 0.3, true)).toBe("$0.30");
  });
});

// QA's finding 2 on 7886b08: the "user" notice writes spend with formatSpend.
// Past the ceiling, rounded half up, $0.3557 would show as $0.36.
describe("the paused notice's amount (USE-80)", () => {
  it("rounds spend past the ceiling down", () => {
    const past: BudgetStatus = { ...user, spentUsd: 0.3557 };
    expect(noticeText(past, "user", { place: "home" }, NOW, false).line2).toContain("Today's AI use: $0.35 of your $0.30 daily limit.");
    expect(noticeText(past, "user", { place: "import", waiting: 3 }, NOW, false).line2).toContain("Today's AI use: $0.35 of your $0.30 daily limit.");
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

// USE-56: big imports leave room for new saves. The words are the design's,
// docs/DESIGN.md, "Big imports leave room for new saves (USE-56)".
describe("imports held at 80%", () => {
  const imports: BudgetStatus = { spentUsd: 0.24, ceilingUsd: 0.3, paused: "imports", resumesAt: MIDNIGHT, importPace: { today: 0, perDay: 150, basis: "typical" } };
  const NBSP = " ";

  it("ends at resumesAt like the user's own pause", () => {
    expect(pausedNow(imports, NOW)).toBe("imports");
    expect(pausedNow(imports, Date.parse(MIDNIGHT))).toBeNull();
  });

  it("home's notice: the rule, today's use, and that imports are read after that", () => {
    expect(noticeText(imports, "imports", { place: "home" }, NOW, true, LONDON)).toEqual({
      icon: "pause",
      line1: "Reading imported images is paused until 12:00 AM tomorrow",
      line2: "Imported images are read up to 80% of your daily AI limit, so what you save is still read. Today's AI use: $0.24 of your $0.30. They're read after that, with nothing for you to do.",
    });
    expect(noticeText(imports, "imports", { place: "home" }, NOW, false).line1).toBe("Reading imported images is paused");
  });

  it("the Reading block's notice, with the estimate, one or many, and without it when there is none", () => {
    expect(noticeText(imports, "imports", { place: "import", waiting: 292, days: 2 }, NOW, false).line2).toBe(
      `Imported images are read up to 80% of your daily AI limit, so what you save is still read. Today's AI use: $0.24 of your $0.30. The 292 waiting are read after that by themselves, which may take about 2${NBSP}days. You can close this screen.`,
    );
    expect(noticeText(imports, "imports", { place: "import", waiting: 1, days: 1 }, NOW, false).line2).toContain("The 1 waiting is read after that by itself, which may take about a day. You can close this screen.");
    expect(noticeText(imports, "imports", { place: "import", waiting: 292, days: null }, NOW, false).line2).toContain("The 292 waiting are read after that by themselves. You can close this screen.");
  });

  it("the user's own pause on the import page gains the same estimate", () => {
    expect(noticeText(user, "user", { place: "import", waiting: 292, days: 2 }, NOW, false).line2).toBe(
      `Today's AI use: $0.30 of your $0.30 daily limit. The 292 waiting are read after that by themselves, which may take about 2${NBSP}days. You can close this screen.`,
    );
    // Home's user notice is unchanged.
    expect(noticeText(user, "user", { place: "home" }, NOW, false).line2).not.toContain("may take");
  });

  it("the start page's note and the announcement", () => {
    expect(backlogNote(292, imports, "imports", NOW, false)).toBe("292 imported images are waiting. Reading them is paused.");
    expect(backlogNote(1, imports, "imports", NOW, false)).toBe("1 imported image is waiting. Reading it is paused.");
    expect(backlogNote(292, imports, "imports", NOW, true)).toMatch(/^292 imported images are waiting\. Reading them is paused until .+ (today|tomorrow)\.$/);
    expect(pauseAnnouncement(imports, "imports", NOW)).toMatch(/^Reading imported images paused until .+ (today|tomorrow)\.$/);
  });

  it("never says midnight, UTC, failed or stopped", () => {
    const all = [
      noticeText(imports, "imports", { place: "home" }, NOW, true, LONDON),
      noticeText(imports, "imports", { place: "import", waiting: 292, days: 2 }, NOW, true, LONDON),
      backlogNote(292, imports, "imports", NOW, true),
      pauseAnnouncement(imports, "imports", NOW),
    ];
    expect(JSON.stringify(all)).not.toMatch(/midnight|UTC|fail|stop|error|limit reached/i);
  });

  it("parses the pause and a pace of whole images, and refuses a pace that is not one", () => {
    expect(parseBudgetStatus(imports)).toEqual(imports);
    expect(parseBudgetStatus({ ...imports, importPace: null })).toEqual({ ...imports, importPace: null });
    expect(parseBudgetStatus({ ...user })).not.toHaveProperty("importPace");
    for (const importPace of [
      { today: 0, perDay: 0, basis: "own" },
      { today: -1, perDay: 1, basis: "own" },
      { today: 0.5, perDay: 1, basis: "own" },
      { today: 0, perDay: 1_000_001, basis: "own" },
      { today: 0, perDay: "150", basis: "own" },
      { today: 0, perDay: 150, basis: "guess" },
      "fast",
    ]) {
      expect(parseBudgetStatus({ ...imports, importPace })).toBeNull();
    }
  });
});

describe("the estimate", () => {
  const pace = { today: 0, perDay: 150, basis: "typical" as const };

  it("is about a day, or about N days with a no-break space, and none when the rest fits today", () => {
    expect(aboutDays(1)).toBe("about a day");
    expect(aboutDays(2)).toBe("about 2 days");
    expect(aboutDays(1250)).toBe("about 1,250 days");
    expect(estimateDays(292, pace)).toBe(2);
    expect(estimateDays(0, pace)).toBeNull();
    expect(estimateDays(10, { ...pace, today: 10 })).toBeNull();
    expect(estimateDays(null, pace)).toBeNull();
    expect(estimateDays(292, null)).toBeNull();
    expect(estimateDays(292, undefined)).toBeNull();
  });

  it("the Reading block's line and the import row's line 3", () => {
    expect(readingEstimate(2)).toBe("With your daily AI limit, the rest may take about 2 days.");
    expect(rowEstimate(1)).toBe("The rest may take about a day");
  });
});

describe("the note before starting", () => {
  const open: BudgetStatus = { spentUsd: 0, ceilingUsd: 0.3, paused: null, resumesAt: null, importPace: { today: 150, perDay: 150, basis: "typical" } };
  const tail = "It goes on by itself after the upload, and what you save meanwhile is still read.";

  it("says about how many days, counting earlier imports still waiting, which are read first", () => {
    expect(startNote({ analyzed: true, budget: open, chosen: 400, earlier: 0 })).toEqual({ icon: "clock", text: `With your daily AI limit, reading these may take about 2 days. ${tail}` });
    expect(startNote({ analyzed: true, budget: open, chosen: 400, earlier: 292 })).toEqual({
      icon: "clock",
      text: `With your daily AI limit and the 292 imported images still waiting, reading these may take about 4 days. ${tail}`,
    });
    expect(startNote({ analyzed: true, budget: open, chosen: 100, earlier: 51 })?.text).toBe(`With your daily AI limit and the 51 imported images still waiting, reading these may take about a day. ${tail}`);
    expect(startNote({ analyzed: true, budget: open, chosen: 150, earlier: 1 })?.text).toContain("and the 1 imported image still waiting,");
  });

  it("has no note when everything fits today, or the batch is not analyzed", () => {
    expect(startNote({ analyzed: true, budget: open, chosen: 150, earlier: null })).toBeNull();
    expect(startNote({ analyzed: false, budget: open, chosen: 1000, earlier: 292 })).toBeNull();
    expect(startNote({ analyzed: false, budget: { ...open, paused: "off" }, chosen: 1000, earlier: 0 })).toBeNull();
  });

  it("starts from the next day while paused, since today's room is already used", () => {
    const paused: BudgetStatus = { ...open, spentUsd: 0.24, paused: "imports", resumesAt: MIDNIGHT, importPace: { today: 0, perDay: 150, basis: "typical" } };
    expect(startNote({ analyzed: true, budget: paused, chosen: 5, earlier: 0 })?.text).toContain("may take about a day");
  });

  it("says reading is off, or the credit has run out, before the numbers", () => {
    expect(startNote({ analyzed: true, budget: { ...off, importPace: null }, chosen: 5, earlier: 0 })).toEqual({ icon: "off", text: "Reading is turned off, so these won't be described. They'll be in your list." });
    expect(startNote({ analyzed: true, budget: { ...credit, importPace: null }, chosen: 5, earlier: 0 })).toEqual({
      icon: "pause",
      text: "Reading is paused: this Tuckaway's AI credit has run out. These are read once credit is added.",
    });
  });

  it("says several days only when the status could not be read and the count is 150 or more", () => {
    expect(startNote({ analyzed: true, budget: null, chosen: 100, earlier: 50 })).toEqual({ icon: "clock", text: `With your daily AI limit and the 50 imported images still waiting, reading these may take several days. ${tail}` });
    expect(startNote({ analyzed: true, budget: null, chosen: 149, earlier: null })).toBeNull();
    // A status with no pace: images cost nothing, and the limit never holds them back.
    expect(startNote({ analyzed: true, budget: { ...open, importPace: null }, chosen: 1000, earlier: 0 })).toBeNull();
    expect(startNote({ analyzed: true, budget: { spentUsd: 0, ceilingUsd: 0.3, paused: null, resumesAt: null }, chosen: 1000, earlier: 0 })).toBeNull();
  });
});
