import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { AFTER_SCROLL_MS, CLAIM_PX, DECIDE_PX, EDGE_PX, endTouch, FLICK_MS, FLICK_PX_PER_MS, goesSideways, isTap, moveTouch, revealOf, SETTLE_MS, SIDEWAYS, startTouch, type Direction, type Point, type RowTouch } from "./row-swipe";

// The touch rules of docs/DESIGN.md "Delete from a row (USE-214)": the 24px
// edges, the 150ms after a scroll, the first 10px at least twice as sideways
// as up or down and toward the row's start, half way or a flick when the
// finger lifts, and never half open.

const WIDTH = 412;
const FULL = 88;
const at = (x: number, y: number, t: number): Point => ({ x, y, t });

/** A touch from `from` through `points`, with the page in `direction`. */
function touch(from: Point, points: Point[], { open = false, direction = "ltr" as Direction, scrolledAt = -Infinity } = {}): RowTouch {
  return points.reduce((state, point) => moveTouch(state, point, direction), startTouch(from, { width: WIDTH, scrolledAt, open }));
}

describe("the numbers", () => {
  it("are the design's", () => {
    expect([EDGE_PX, AFTER_SCROLL_MS, DECIDE_PX, SIDEWAYS, FLICK_PX_PER_MS, FLICK_MS, SETTLE_MS]).toEqual([24, 150, 10, 2, 0.5, 100, 180]);
  });

  it("settle a row for as long as the stylesheet moves it", () => {
    // The row's classes take their length from the token, and the row stops
    // sliding by this number: a token changed alone fails here.
    const css = readFileSync(path.join(process.cwd(), "src", "app", "globals.css"), "utf8");
    expect([...css.matchAll(/--motion-base:\s*([^;]+);/g)].map((found) => found[1])).toEqual([`${SETTLE_MS}ms`]);
  });
});

describe("where a touch may start a swipe", () => {
  it.each([
    [0, "ignored"],
    [EDGE_PX - 1, "ignored"],
    [EDGE_PX, "deciding"],
    [WIDTH / 2, "deciding"],
    [WIDTH - EDGE_PX, "deciding"],
    [WIDTH - EDGE_PX + 1, "ignored"],
    [WIDTH - 1, "ignored"],
  ])("at %spx from the left is %s: within 24px of either edge it is Android's Back", (x, phase) => {
    expect(startTouch(at(x, 300, 1000), { width: WIDTH, scrolledAt: -Infinity, open: false }).phase).toBe(phase);
  });

  it("is never a swipe within 150ms after the page last scrolled: it only stops the list", () => {
    expect(startTouch(at(300, 300, 1149), { width: WIDTH, scrolledAt: 1000, open: false }).phase).toBe("ignored");
    expect(startTouch(at(300, 300, 1150), { width: WIDTH, scrolledAt: 1000, open: false }).phase).toBe("deciding");
  });

  it("never moves the row from an edge, however sideways the finger goes", () => {
    const fromEdge = touch(at(WIDTH - 10, 300, 0), [at(WIDTH - 60, 300, 50), at(WIDTH - 200, 300, 100)]);
    expect(fromEdge.phase).toBe("ignored");
    expect(revealOf(fromEdge, at(WIDTH - 200, 300, 100), FULL, "ltr")).toBe(0);
    expect(endTouch(fromEdge, at(WIDTH - 200, 300, 120), FULL, "ltr")).toBeNull();
  });
});

describe("the first 10px", () => {
  it("decide nothing while the finger has moved less than 10px: that is a tap", () => {
    const short = touch(at(300, 300, 0), [at(294, 304, 30)]);
    expect(short.phase).toBe("deciding");
    expect(isTap(short)).toBe(true);
    expect(endTouch(short, at(294, 304, 40), FULL, "ltr")).toBeNull();
  });

  it("make a swipe of a movement toward the row's start (left) at least twice as far sideways as up or down", () => {
    expect(touch(at(300, 300, 0), [at(290, 300, 20)]).phase).toBe("swiping");
    // Exactly twice: 12 across, 6 down.
    expect(touch(at(300, 300, 0), [at(288, 306, 20)]).phase).toBe("swiping");
    // A little less than twice: a scroll, or nothing.
    expect(touch(at(300, 300, 0), [at(288, 307, 20)]).phase).toBe("ignored");
  });

  it("never make a swipe of a diagonal or an up-and-down movement", () => {
    expect(touch(at(300, 300, 0), [at(292, 308, 20)]).phase).toBe("ignored");
    expect(touch(at(300, 300, 0), [at(300, 280, 20)]).phase).toBe("ignored");
  });

  it("are decided once: a touch that began as a scroll never moves the row, however sideways it goes later", () => {
    const scroll = touch(at(300, 300, 0), [at(300, 312, 20), at(200, 312, 60), at(100, 312, 90)]);
    expect(scroll.phase).toBe("ignored");
    expect(revealOf(scroll, at(100, 312, 90), FULL, "ltr")).toBe(0);
  });

  it("on a closed row, ignore a swipe toward the row's end (right): it only ever closes an open row", () => {
    expect(touch(at(200, 300, 0), [at(212, 300, 20)]).phase).toBe("ignored");
    expect(touch(at(200, 300, 0), [at(212, 300, 20)], { open: true }).phase).toBe("swiping");
  });
});

describe("whether the page may scroll with the touch", () => {
  const from = { x: 200, y: 300 };
  const to = (across: number, down: number) => goesSideways(from, { x: from.x + across, y: from.y + down });

  it("is answered from 6px across or down, before the 10px that decide a swipe", () => {
    expect(CLAIM_PX).toBe(6);
    for (const way of [-1, 1]) {
      expect(to(way * 5, 0)).toBeNull();
      expect(to(way * 6, 0)).toBe(true);
      expect(to(way * 9, 0)).toBe(true);
      expect(to(0, way * 5)).toBeNull();
      expect(to(0, way * 6)).toBe(false);
      expect(to(0, way * 9)).toBe(false);
    }
    expect(to(-5, 5), "7px in all, and still not 6px either way").toBeNull();
  });

  it("goes by the way it leans most, and leaves an even one to the page", () => {
    expect(to(-9, 8)).toBe(true);
    expect(to(-8, 9)).toBe(false);
    expect(to(-8, 8)).toBe(false);
    expect(to(6, 6)).toBe(false);
  });
});

describe("while swiping", () => {
  it("shows as much of the Delete as the finger has moved toward the start, up to its full width and no further", () => {
    const swipe = touch(at(300, 300, 0), [at(288, 300, 20)]);
    expect(revealOf(swipe, at(288, 300, 20), FULL, "ltr")).toBe(12);
    expect(revealOf(swipe, at(250, 300, 40), FULL, "ltr")).toBe(50);
    expect(revealOf(swipe, at(100, 300, 60), FULL, "ltr")).toBe(FULL);
    // Back past where it started: nothing shows, never less.
    expect(revealOf(swipe, at(350, 300, 80), FULL, "ltr")).toBe(0);
  });

  it("closes an open row as the finger goes toward the end", () => {
    const swipe = touch(at(300, 300, 0), [at(312, 300, 20)], { open: true });
    expect(revealOf(swipe, at(312, 300, 20), FULL, "ltr")).toBe(FULL - 12);
    expect(revealOf(swipe, at(400, 300, 60), FULL, "ltr")).toBe(0);
  });
});

describe("when the finger lifts", () => {
  /** A slow swipe to `x` that rests there for longer than a flick is measured. */
  const slowTo = (x: number, open = false) => {
    const start = at(300, 300, 0);
    const swipe = touch(start, [at(open ? 312 : 288, 300, 50), at(x, 300, 400)], { open });
    return { swipe, lift: at(x, 300, 400 + FLICK_MS + 50) };
  };

  it("opens the row with at least half of the Delete showing, and closes it with less: never half open", () => {
    const half = slowTo(300 - FULL / 2);
    expect(endTouch(half.swipe, half.lift, FULL, "ltr")).toBe("open");
    const less = slowTo(300 - FULL / 2 + 1);
    expect(endTouch(less.swipe, less.lift, FULL, "ltr")).toBe("close");
    const all = slowTo(100);
    expect(endTouch(all.swipe, all.lift, FULL, "ltr")).toBe("open");
  });

  it("closes an open row swiped more than half way toward its end, and keeps it open otherwise", () => {
    const most = slowTo(300 + FULL / 2 + 1, true);
    expect(endTouch(most.swipe, most.lift, FULL, "ltr")).toBe("close");
    const little = slowTo(300 + FULL / 2 - 1, true);
    expect(endTouch(little.swipe, little.lift, FULL, "ltr")).toBe("open");
  });

  it("opens on a flick toward the start however little shows, and closes on a flick toward the end however much shows", () => {
    // 20px in 30ms: 0.67px per ms, with only 20px of the Delete showing.
    const openFlick = touch(at(300, 300, 0), [at(290, 300, 15), at(280, 300, 30)]);
    expect(endTouch(openFlick, at(280, 300, 30), FULL, "ltr")).toBe("open");
    // Most of the Delete showed, then the finger flicked back toward the end.
    const closeFlick = touch(at(300, 300, 0), [at(288, 300, 50), at(220, 300, 300), at(235, 300, 330), at(250, 300, 360)]);
    expect(revealOf(closeFlick, at(250, 300, 360), FULL, "ltr")).toBe(50);
    expect(endTouch(closeFlick, at(250, 300, 360), FULL, "ltr")).toBe("close");
  });

  it("measures a flick over the last 100ms only, at 0.5px per ms or faster", () => {
    // Swiped, brought back, then 50px toward the start in the last 100ms:
    // 0.5px per ms exactly, with less than half of the Delete showing.
    const back = [at(280, 300, 50), at(320, 300, 300)];
    const exact = touch(at(300, 300, 0), back);
    expect(revealOf(exact, at(270, 300, 400), FULL, "ltr")).toBeLessThan(FULL / 2);
    expect(endTouch(exact, at(270, 300, 400), FULL, "ltr")).toBe("open");
    // 49px in the same 100ms is not a flick, and the half-way rule closes it.
    expect(endTouch(touch(at(300, 300, 0), back), at(271, 300, 400), FULL, "ltr")).toBe("close");
    // Fast long ago, then resting: not a flick, so the half-way rule decides.
    const rested = touch(at(300, 300, 0), [at(270, 300, 20)]);
    expect(endTouch(rested, at(270, 300, 300), FULL, "ltr")).toBe("close");
  });

  it("is nothing for a touch that never became a swipe", () => {
    expect(endTouch({ phase: "ignored" }, at(0, 0, 0), FULL, "ltr")).toBeNull();
  });
});

describe("right to left", () => {
  it("mirrors everything for a right-to-left page: the start is the right, and the edges hold at both sides", () => {
    const toRight = touch(at(200, 300, 0), [at(212, 300, 20)], { direction: "rtl" });
    expect(toRight.phase).toBe("swiping");
    expect(revealOf(toRight, at(250, 300, 40), FULL, "rtl")).toBe(50);
    expect(touch(at(200, 300, 0), [at(188, 300, 20)], { direction: "rtl" }).phase).toBe("ignored");
    expect(startTouch(at(10, 300, 0), { width: WIDTH, scrolledAt: -Infinity, open: false }).phase).toBe("ignored");
    expect(startTouch(at(WIDTH - 10, 300, 0), { width: WIDTH, scrolledAt: -Infinity, open: false }).phase).toBe("ignored");
  });
});
