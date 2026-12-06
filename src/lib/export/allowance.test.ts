import { describe, expect, it } from "vitest";

import { addDays, allowanceFor, usedInWindow, utcDay, windowStart } from "./allowance";

describe("the weekly image allowance", () => {
  it("counts the seven UTC days that end today, and nothing outside them", () => {
    const rows = [
      { day: "2026-11-29", images: 500 }, // eight days ago: out
      { day: "2026-11-30", images: 100 }, // first day of the window
      { day: "2026-12-06", images: 20 },
      { day: "2026-12-07", images: 999 }, // tomorrow: out
    ];
    expect(windowStart("2026-12-06")).toBe("2026-11-30");
    expect(usedInWindow(rows, "2026-12-06")).toBe(120);
  });

  it("ignores counts that are not whole and positive", () => {
    expect(usedInWindow([{ day: "2026-12-06", images: -5 }, { day: "2026-12-06", images: 1.5 }, { day: "2026-12-06", images: Number.NaN }], "2026-12-06")).toBe(0);
  });

  it("is the cap less the week, and today when the whole export fits", () => {
    expect(allowanceFor([{ day: "2026-12-05", images: 1000 }], 4000, 2980, "2026-12-06")).toEqual({ left: 3000, fullExportFrom: "2026-12-06", cap: 4000 });
  });

  it("names the first day on which the export fits, as the oldest days drop out", () => {
    const rows = [
      { day: "2026-12-01", images: 2000 },
      { day: "2026-12-04", images: 980 },
    ];
    // 1,020 left today. 2,980 fit once 1 Dec leaves the window, on 8 Dec.
    expect(allowanceFor(rows, 4000, 2980, "2026-12-06")).toEqual({ left: 1020, fullExportFrom: "2026-12-08", cap: 4000 });
  });

  it("never fits more than the cap, and a cap of 0 fits no image", () => {
    expect(allowanceFor([], 4000, 4001, "2026-12-06").fullExportFrom).toBeNull();
    expect(allowanceFor([], 0, 1, "2026-12-06")).toEqual({ left: 0, fullExportFrom: null, cap: 0 });
  });

  it("has nothing to wait for when no image is needed", () => {
    expect(allowanceFor([{ day: "2026-12-06", images: 4000 }], 4000, 0, "2026-12-06")).toEqual({ left: 0, fullExportFrom: "2026-12-06", cap: 4000 });
  });

  it("works in UTC across months and years", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(utcDay(Date.parse("2026-12-06T23:30:00-05:00"))).toBe("2026-12-07");
  });
});
