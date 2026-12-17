import { describe, expect, it } from "vitest";

import { CLOSED_HEADING, FULL_HEADING, fullParagraph } from "./sign-up-state";

// The full view's words (USE-104, docs/DESIGN.md "Create an account",
// section 7), in a fixed time zone and locale.

const plain = (text: string) => text.replace(/\s/g, " ");
const COLOMBO = { timeZone: "Asia/Colombo", locale: "en-GB" };
const NEW_YORK = { timeZone: "America/New_York", locale: "en-US" };
const FIRST = "Tuckaway can't take more new accounts at the moment.";
const LAST = "If you already have an account, sign in as usual.";

describe("fullParagraph", () => {
  const now = Date.parse("2026-12-09T15:00:00Z");

  it("has one heading for every full state, with no calendar word, apart from the closed view's", () => {
    expect(FULL_HEADING).toBe("Sign-ups are full for now");
    expect(FULL_HEADING).not.toMatch(/today|tomorrow|month|hour/i);
    expect(FULL_HEADING).not.toBe(CLOSED_HEADING);
  });

  it("gives the hour no clock time, whatever resetsAt says", () => {
    for (const resetsAt of ["2026-12-09T16:05:00Z", undefined, "not a time"]) {
      expect(fullParagraph("full_hour", resetsAt, now, COLOMBO)).toBe(`${FIRST} Try again in about an hour. ${LAST}`);
    }
  });

  it("gives the day the next reset in the reader's own time, after, never from", () => {
    expect(plain(fullParagraph("full_day", "2026-12-10T00:00:00Z", now, COLOMBO))).toBe(`${FIRST} Try again after 5:30 tomorrow. ${LAST}`);
    expect(plain(fullParagraph("full_day", "2026-12-10T00:00:00Z", now, NEW_YORK))).toBe(`${FIRST} Try again after 7:00 PM today. ${LAST}`);
  });

  it("gives the month a date when it is further away than tomorrow", () => {
    expect(plain(fullParagraph("full_month", "2027-01-01T00:00:00Z", now, COLOMBO))).toBe(`${FIRST} Try again after 5:30 on 1 January. ${LAST}`);
    expect(plain(fullParagraph("full_month", "2027-01-01T00:00:00Z", now, NEW_YORK))).toBe(`${FIRST} Try again after 7:00 PM on December 31. ${LAST}`);
    expect(plain(fullParagraph("full_month", "2027-01-01T00:00:00Z", Date.parse("2026-12-31T10:00:00Z"), COLOMBO))).toBe(`${FIRST} Try again after 5:30 tomorrow. ${LAST}`);
  });

  // QA on PR #142: at 320px with 200% text "5:30" and "AM" fell on different
  // lines, because Intl gave a plain space between them.
  it("keeps the clock time on one line, and leaves the words around it as they are", () => {
    const breaking = /[^\S\u00a0\u202f]/;
    const day = fullParagraph("full_day", "2026-12-10T00:00:00Z", now, NEW_YORK);
    const month = fullParagraph("full_month", "2027-01-01T00:00:00Z", now, NEW_YORK);
    for (const [words, after] of [[day, " today."], [month, " on December 31."]] as const) {
      const time = words.slice(words.indexOf("after ") + "after ".length, words.indexOf(after));
      expect(plain(time)).toBe("7:00 PM");
      expect(time).not.toMatch(breaking);
    }
    expect(plain(fullParagraph("full_day", "2026-12-10T00:00:00Z", now, COLOMBO))).toContain("after 5:30 tomorrow.");
    expect(fullParagraph("full_day", "2026-12-10T00:00:00Z", now, COLOMBO)).toContain(" tomorrow.");
  });

  // localTime says "tomorrow" for a time it cannot read, which would read "after tomorrow".
  it.each([
    ["missing", undefined],
    ["not a string", 1_765_000_000_000],
    ["unreadable", "not a time"],
    ["not later than now", "2026-12-09T15:00:00Z"],
    ["in the past", "2026-12-01T00:00:00Z"],
  ])("falls back to the sentence with no time when resetsAt is %s", (_name, resetsAt) => {
    expect(fullParagraph("full_day", resetsAt, now, COLOMBO)).toBe(`${FIRST} Try again tomorrow. ${LAST}`);
    expect(fullParagraph("full_month", resetsAt, now, COLOMBO)).toBe(`${FIRST} Try again next month. ${LAST}`);
  });

  it("names no number, no limit and no UTC, and never says from or midnight", () => {
    for (const reason of ["full_hour", "full_day", "full_month"] as const) {
      const words = fullParagraph(reason, reason === "full_month" ? "2027-01-01T00:00:00Z" : "2026-12-10T00:00:00Z", now, COLOMBO);
      expect(words).not.toMatch(/\b(10|50|2,?400|100|3,?000)\b|UTC|from|midnight|limit/i);
    }
  });
});
