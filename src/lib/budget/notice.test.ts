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
    [0.123456, 0.0001, "$0.1235"],
    [0.305, 0.3, "$0.31"],
    // USE-81: a ceiling has at most four places, so it is shown as it is.
    [0.3001, 0.3001, "$0.3001"],
    [0.0001, 0.0001, "$0.0001"],
    [999.9999, 999.9999, "$999.9999"],
  ])("writes %s against a ceiling of %s as %s", (amount, ceiling, text) => {
    expect(formatUsd(amount, ceiling)).toBe(text);
  });
});

// USE-80: spend rounds down, the ceiling still half up.
describe("formatSpend", () => {
  it.each([
    [0.3, 0.3, "$0.30"],
    [1, 1, "$1.00"],
    [0, 0.3, "$0.00"],
    [0.32, 0.3, "$0.32"],
    [0.125, 0.3, "$0.12"],
    [0.2999, 0.3, "$0.29"],
    [0.29996, 0.3, "$0.29"],
    [0.2399, 0.3, "$0.23"],
    [0.0049, 0.005, "$0.004"],
    [0.00049, 0.0005, "$0.0004"],
    [0.123456, 0.0001, "$0.1234"],
    [0.305, 0.3, "$0.30"],
    // Numbers that floating point arithmetic would push under a cent.
    [0.29, 0.3, "$0.29"],
    [0.57, 0.3, "$0.57"],
    [1.1, 1, "$1.10"],
    [999.99, 1000, "$999.99"],
    [1000, 1000, "$1000.00"],
    [1e-7, 0.0005, "$0.0000"],
    // USE-81: the finest ceilings, one step under and at them.
    [0.3, 0.3001, "$0.3000"],
    [0.3001, 0.3001, "$0.3001"],
    [0, 0.0001, "$0.0000"],
    [0.0001, 0.0001, "$0.0001"],
    [999.9998, 999.9999, "$999.9998"],
  ])("writes %s against a ceiling of %s as %s", (amount, ceiling, text) => {
    expect(formatSpend(amount, ceiling)).toBe(text);
  });

  it("never shows the ceiling's amount for any spend under it", () => {
    for (let tenThousandths = 0; tenThousandths < 3000; tenThousandths++) {
      expect(formatSpend(tenThousandths / 10_000, 0.3)).not.toBe("$0.30");
    }
    expect(formatSpend(3000 / 10_000, 0.3)).toBe("$0.30");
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
    expect(untilText(MIDNIGHT, NOW, { timeZone: "UTC", locale: "en-US" })).toBe(" until 12:00 AM tomorrow at the latest");
    expect(untilText(MIDNIGHT, NOW, { timeZone: "Asia/Colombo", locale: "en-US" })).toBe(" until 5:30 AM tomorrow at the latest");
  });

  it("says today when the time falls on the browser's current day", () => {
    // 19:00 in New York on the 6th, seen at 10:30 there.
    expect(untilText(MIDNIGHT, NOW, { timeZone: "America/New_York", locale: "en-US" })).toBe(" until 7:00 PM today at the latest");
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
      line1: "Reading is paused until 12:00 AM tomorrow at the latest",
      line2: "Today's AI use: $0.30 of your $0.30 daily limit. The pause can end sooner if this Tuckaway's limit is raised. What you save is kept and read after that, with nothing for you to do.",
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
      "Today's AI use: $0.30 of your $0.30 daily limit. The pause can end sooner if this Tuckaway's limit is raised. The 292 waiting are read after that by themselves. You can close this screen.",
    );
    expect(noticeText(user, "user", { place: "import", waiting: 1 }, NOW, false).line2).toBe(
      "Today's AI use: $0.30 of your $0.30 daily limit. The pause can end sooner if this Tuckaway's limit is raised. The 1 waiting is read after that by itself. You can close this screen.",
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
    expect(pauseAnnouncement(user, "user", NOW)).toMatch(/^Reading paused until .+ (today|tomorrow) at the latest\.$/);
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
      line1: "Reading imported images is paused until 12:00 AM tomorrow at the latest",
      line2: "Imported images are read up to 80% of your daily AI limit, so what you save is still read. Today's AI use: $0.24 of your $0.30. The pause can end sooner if this Tuckaway's limit is raised. They're read after that, with nothing for you to do.",
    });
    expect(noticeText(imports, "imports", { place: "home" }, NOW, false).line1).toBe("Reading imported images is paused");
  });

  it("the Reading block's notice, with the estimate, one or many, and without it when there is none", () => {
    expect(noticeText(imports, "imports", { place: "import", waiting: 292, days: 2 }, NOW, false).line2).toBe(
      `Imported images are read up to 80% of your daily AI limit, so what you save is still read. Today's AI use: $0.24 of your $0.30. The pause can end sooner if this Tuckaway's limit is raised. The 292 waiting are read after that by themselves, which may take about 2${NBSP}days. You can close this screen.`,
    );
    expect(noticeText(imports, "imports", { place: "import", waiting: 1, days: 1 }, NOW, false).line2).toContain("The 1 waiting is read after that by itself, which may take about a day. You can close this screen.");
    expect(noticeText(imports, "imports", { place: "import", waiting: 292, days: null }, NOW, false).line2).toContain("The 292 waiting are read after that by themselves. You can close this screen.");
  });

  it("the user's own pause on the import page gains the same estimate", () => {
    expect(noticeText(user, "user", { place: "import", waiting: 292, days: 2 }, NOW, false).line2).toBe(
      `Today's AI use: $0.30 of your $0.30 daily limit. The pause can end sooner if this Tuckaway's limit is raised. The 292 waiting are read after that by themselves, which may take about 2${NBSP}days. You can close this screen.`,
    );
    // Home's user notice is unchanged.
    expect(noticeText(user, "user", { place: "home" }, NOW, false).line2).not.toContain("may take");
  });

  it("the start page's note and the announcement", () => {
    expect(backlogNote(292, imports, "imports", NOW, false)).toBe("292 imported images are waiting. Reading them is paused.");
    expect(backlogNote(1, imports, "imports", NOW, false)).toBe("1 imported image is waiting. Reading it is paused.");
    expect(backlogNote(292, imports, "imports", NOW, true)).toMatch(/^292 imported images are waiting\. Reading them is paused until .+ (today|tomorrow) at the latest\.$/);
    expect(pauseAnnouncement(imports, "imports", NOW)).toMatch(/^Reading imported images paused until .+ (today|tomorrow) at the latest\.$/);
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
    expect(readingEstimate(2, 2)).toBe("With your daily AI limit, the rest may take about 2 days.");
    expect(readingEstimate(2, 1)).toBe("With your daily AI limit, the waiting image may take about 2 days.");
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

// USE-69: the user's pause and the imports' pause can end sooner, at the next
// worker run after the limit is raised or a price lowered. The words give the
// time as a limit and say why, and never when reading starts again. The
// words are the design's, docs/DESIGN.md, "AI spending ceiling (USE-38)".
describe("a pause that can end sooner", () => {
  const imports: BudgetStatus = { spentUsd: 0.24, ceilingUsd: 0.3, paused: "imports", resumesAt: MIDNIGHT };
  const SOONER = "The pause can end sooner if this Tuckaway's limit is raised.";
  const places = [{ place: "home" as const }, { place: "import" as const, waiting: 292, days: 2 }, { place: "import" as const, waiting: 1 }];

  it("puts the reason between today's use and what happens after, in both pauses and every place, on the server and in the browser", () => {
    for (const [budget, paused, amounts] of [
      [user, "user", "Today's AI use: $0.30 of your $0.30 daily limit."],
      [imports, "imports", "Today's AI use: $0.24 of your $0.30."],
    ] as const) {
      for (const where of places) {
        for (const inBrowser of [false, true]) {
          const { line2 } = noticeText(budget, paused, where, NOW, inBrowser, LONDON);
          expect(line2).toContain(`${amounts} ${SOONER} ${where.place === "home" ? "" : "The "}`);
          expect(line2.split(SOONER)).toHaveLength(2);
        }
      }
    }
  });

  it("never says 'at the latest' in the server's render, or without a time", () => {
    for (const [budget, paused] of [[user, "user"], [imports, "imports"]] as const) {
      expect(noticeText(budget, paused, { place: "home" }, NOW, false).line1).toMatch(/^Reading (imported images )?is paused$/);
      expect(noticeText({ ...budget, resumesAt: null }, paused, { place: "home" }, NOW, true).line1).toMatch(/^Reading (imported images )?is paused$/);
      expect(backlogNote(292, budget, paused, NOW, false)).not.toContain("latest");
      expect(pauseAnnouncement({ ...budget, resumesAt: null }, paused, NOW)).toMatch(/^Reading (imported images )?paused\.$/);
    }
  });

  it("the start page's note for the user's pause gives the time as a limit, with no reason", () => {
    expect(backlogNote(292, user, "user", NOW, true)).toMatch(/^292 imported images are waiting\. Reading is paused until .+ (today|tomorrow) at the latest\.$/);
    expect(backlogNote(1, user, "user", NOW, true)).toMatch(/^1 imported image is waiting\. Reading is paused until .+ (today|tomorrow) at the latest\.$/);
    expect(backlogNote(1, imports, "imports", NOW, true)).toMatch(/^1 imported image is waiting\. Reading it is paused until .+ (today|tomorrow) at the latest\.$/);
    expect(backlogNote(292, user, "user", NOW, true)).not.toContain("sooner");
    expect(pauseAnnouncement(user, "user", NOW)).not.toContain("sooner");
  });

  it("never gives a time when reading starts, a control, or a countdown", () => {
    const all = [user, imports].flatMap((budget) => {
      const paused = budget.paused as "user" | "imports";
      return [
        ...places.map((where) => noticeText(budget, paused, where, NOW, true, LONDON)),
        backlogNote(292, budget, paused, NOW, true),
        pauseAnnouncement(budget, paused, NOW),
      ];
    });
    const words = JSON.stringify(all);
    expect(words).not.toMatch(/not before|from \d|\bby \d|starts again|resumes|midnight|UTC|minutes?\b|settings|raise it|button/i);
    expect(words).not.toMatch(/(?<!at the) latest/);
  });

  it("leaves the 'off' and 'credit' words as they were", () => {
    expect(JSON.stringify([noticeText(off, "off", { place: "home" }, NOW, true), noticeText(credit, "credit", { place: "home" }, NOW, true)])).not.toMatch(/sooner|latest/);
  });
});

// USE-100: reading paused for everyone. The words are the designer's,
// docs/DESIGN.md, "Limits", section 5, and the owner's decision of 9 December
// 2026 for the AI Gateway's own budget.
describe("the whole app's ceiling", () => {
  const app: BudgetStatus = { spentUsd: 0.02, ceilingUsd: 0.1, paused: "app", resumesAt: MIDNIGHT };
  const appImports: BudgetStatus = { spentUsd: 0.02, ceilingUsd: 0.1, paused: "app_imports", resumesAt: MIDNIGHT };
  const gateway: BudgetStatus = { spentUsd: 0.02, ceilingUsd: 0.1, paused: "app", resumesAt: null };
  const SHARED = "Everyone using this Tuckaway shares one daily AI limit, and it has been reached. The pause can end sooner if that limit is raised.";

  it("on home, in Settings and on a waiting item's page: paused for everyone, with no amount", () => {
    expect(noticeText(app, "app", { place: "home" }, NOW, true, LONDON)).toEqual({
      icon: "pause",
      line1: "Reading is paused for everyone until 12:00 AM tomorrow at the latest",
      line2: `${SHARED} What you save is kept and read after that, with nothing for you to do.`,
    });
    expect(noticeText(app, "app", { place: "item" }, NOW, true, LONDON).line2).toBe(`${SHARED} This item is read after that, with nothing for you to do.`);
    for (const where of [{ place: "home" as const }, { place: "item" as const }, { place: "import" as const, waiting: 3 }]) {
      expect(JSON.stringify(noticeText(app, "app", where, NOW, true, LONDON))).not.toMatch(/\$/);
    }
  });

  it("leaves the time out of the server's render", () => {
    expect(noticeText(app, "app", { place: "home" }, NOW, false).line1).toBe("Reading is paused for everyone");
  });

  it("on the import page: the waiting count and the estimate", () => {
    expect(noticeText(app, "app", { place: "import", waiting: 292, days: 2 }, NOW, false).line2).toBe(
      `${SHARED} The 292 waiting are read after that by themselves, which may take ${aboutDays(2)}. You can close this screen.`,
    );
    expect(noticeText(app, "app", { place: "import", waiting: 1, days: 1 }, NOW, false).line2).toBe(
      `${SHARED} The 1 waiting is read after that by itself, which may take ${aboutDays(1)}. You can close this screen.`,
    );
    expect(noticeText(app, "app", { place: "import", waiting: 292 }, NOW, false).line2).toBe(`${SHARED} The 292 waiting are read after that by themselves. You can close this screen.`);
  });

  it("imports held at the app's 80%", () => {
    const first = "When this Tuckaway's shared daily AI limit is nearly reached, imported images wait so that what everyone saves is still read. The pause can end sooner if that limit is raised.";
    expect(noticeText(appImports, "app_imports", { place: "home" }, NOW, true, LONDON)).toEqual({
      icon: "pause",
      line1: "Reading imported images is paused for everyone until 12:00 AM tomorrow at the latest",
      line2: `${first} They're read after that, with nothing for you to do.`,
    });
    expect(noticeText(appImports, "app_imports", { place: "import", waiting: 292, days: 2 }, NOW, false).line2).toBe(
      `${first} The 292 waiting are read after that by themselves, which may take ${aboutDays(2)}. You can close this screen.`,
    );
  });

  it("the AI Gateway's own daily budget: paused for everyone, with no time and not the credit words", () => {
    const text = noticeText(gateway, "app", { place: "home" }, NOW, true, LONDON);
    expect(text).toEqual({
      icon: "pause",
      line1: "Reading is paused for everyone",
      line2: "This Tuckaway's daily AI limit has been reached. What you save is kept and read once it resets, with nothing for you to do.",
    });
    expect(JSON.stringify(text)).not.toMatch(/credit|\$|AM|PM|tomorrow|today/);
    // The import page's Reading block: the designer's words of 9 December 2026.
    expect(noticeText(gateway, "app", { place: "import", waiting: 292, days: 2 }, NOW, true, LONDON).line2).toBe(
      "This Tuckaway's daily AI limit has been reached. The 292 waiting are read by themselves once it resets. You can close this screen.",
    );
    expect(noticeText(gateway, "app", { place: "import", waiting: 1 }, NOW, true, LONDON).line2).toBe(
      "This Tuckaway's daily AI limit has been reached. The 1 waiting is read by itself once it resets. You can close this screen.",
    );
    expect(noticeText(gateway, "app", { place: "item" }, NOW, true, LONDON).line2).toBe(
      "This Tuckaway's daily AI limit has been reached. This item is read once it resets, with nothing for you to do.",
    );
    // It lasts until the server says otherwise, as credit does.
    expect(pausedNow(gateway, NOW + 3 * 86_400_000)).toBe("app");
    expect(pausedNow(app, Date.parse(MIDNIGHT))).toBeNull();
  });

  it("the import start page's note and the announcement", () => {
    expect(backlogNote(292, app, "app", NOW, false)).toBe("292 imported images are waiting. Reading is paused for everyone.");
    expect(backlogNote(1, app, "app", NOW, true)).toMatch(/^1 imported image is waiting\. Reading is paused for everyone until .+ at the latest\.$/);
    expect(backlogNote(292, appImports, "app_imports", NOW, false)).toBe("292 imported images are waiting. Reading them is paused for everyone.");
    expect(pauseAnnouncement(app, "app", NOW)).toMatch(/^Reading paused for everyone until .+ (today|tomorrow) at the latest\.$/);
    expect(pauseAnnouncement(appImports, "app_imports", NOW)).toMatch(/^Reading imported images paused for everyone until .+ at the latest\.$/);
    expect(pauseAnnouncement(gateway, "app", NOW)).toBe("Reading paused for everyone.");
  });

  it("is taken from a reply", () => {
    expect(parseBudgetStatus(app)).toEqual(app);
    expect(parseBudgetStatus(appImports)).toEqual(appImports);
    expect(parseBudgetStatus(gateway)).toEqual(gateway);
  });
});
