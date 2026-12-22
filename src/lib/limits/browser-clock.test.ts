import { describe, expect, it } from "vitest";

import { clockTime, dayAndMonth } from "./browser-clock";

// The browser's own clock style (docs/DESIGN.md, "Limits"): the time and the
// day's order follow the browser's language, in its own time zone. Fixed here
// to a time zone and locale, as the app never does.

const NEW_YEAR = Date.parse("2027-01-01T00:00:00Z");
// "5:30 PM" may carry a narrow no-break space before PM, whatever the engine.
const plain = (text: string) => text.replace(/[  ]/g, " ");

describe("clockTime", () => {
  it("writes the time in the locale's own clock style", () => {
    expect(clockTime(NEW_YEAR, { timeZone: "Asia/Colombo", locale: "en-GB" })).toBe("5:30");
    expect(plain(clockTime(NEW_YEAR, { timeZone: "Asia/Colombo", locale: "en-US" }))).toBe("5:30 AM");
    expect(clockTime(NEW_YEAR, { timeZone: "America/New_York", locale: "en-GB" })).toBe("19:00");
    expect(plain(clockTime(NEW_YEAR, { timeZone: "America/New_York", locale: "en-US" }))).toBe("7:00 PM");
  });
});

describe("dayAndMonth", () => {
  it("writes the day and the month spelled out, in the locale's own order and time zone", () => {
    expect(dayAndMonth(NEW_YEAR, { timeZone: "Asia/Colombo", locale: "en-GB" })).toBe("1 January");
    expect(dayAndMonth(NEW_YEAR, { timeZone: "Asia/Colombo", locale: "en-US" })).toBe("January 1");
    expect(dayAndMonth(NEW_YEAR, { timeZone: "America/New_York", locale: "en-GB" })).toBe("31 December");
  });
});
